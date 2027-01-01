use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};
use std::path::Path;
use tempfile::NamedTempFile;

// The source is supplied by the desktop shell. Neither the daemon nor the
// webview can choose a URL or destination.
#[derive(Clone, Copy)]
pub(super) struct Binary {
    pub(super) bytes: u64,
    pub(super) sha256: &'static str,
}

impl Binary {
    // Recheck before loading or removing a managed file. An unrelated file
    // may have replaced the original, even without a change in length.
    pub(super) fn matches(self, path: &Path) -> bool {
        let Ok(file) = std::fs::File::open(path) else {
            return false;
        };
        let mut hash = Sha256::new();
        io::copy(&mut file.take(self.bytes + 1), &mut hash).ok()
            == Some(self.bytes)
            && format!("{:x}", hash.finalize()) == self.sha256
    }

    pub(super) fn stage(
        self,
        dest: &Path,
        mut source: impl Read,
        cancelled: impl Fn() -> bool,
    ) -> io::Result<NamedTempFile> {
        let parent = dest.parent().unwrap_or_else(|| Path::new("."));
        let mut file = NamedTempFile::new_in(parent)?;
        let mut hash = Sha256::new();
        let mut written = 0;
        let mut buffer = [0u8; 32 * 1024];
        loop {
            if cancelled() {
                return Err(io::ErrorKind::Interrupted.into());
            }
            let size = match source.read(&mut buffer) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                result => result?,
            };
            if size == 0 {
                break;
            }
            written += size as u64;
            if written > self.bytes {
                return Err(io::ErrorKind::InvalidData.into());
            }
            hash.update(&buffer[..size]);
            file.write_all(&buffer[..size])?;
        }
        if written != self.bytes
            || format!("{:x}", hash.finalize()) != self.sha256
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        file.as_file().sync_all()?;
        Ok(file)
    }
}

/// A failed transfer drops only its private scratch file. Preserve a model
/// installed by another writer between the initial check and publication.
pub(super) fn publish(file: NamedTempFile, dest: &Path) -> io::Result<()> {
    file.persist_noclobber(dest)
        .map(|_| ())
        .map_err(|e| e.error)
}

// A fresh random receipt binds every account's listening choice to this
// installation. Neither a legacy path nor a filename alone is a receipt.
pub(super) fn install_id(dest: &Path) -> Option<String> {
    let receipt = dest.with_extension("install");
    let meta = receipt.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() != 24 {
        return None;
    }
    let id = std::fs::read_to_string(receipt).ok()?;
    id.bytes().all(|c| c.is_ascii_alphanumeric()).then_some(id)
}

pub(super) fn install(file: NamedTempFile, dest: &Path) -> io::Result<()> {
    let receipt = dest.with_extension("install");
    let mut marker = tempfile::Builder::new()
        .prefix("")
        .rand_bytes(24)
        .tempfile_in(dest.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    let id = marker.path().file_name().unwrap().to_owned();
    marker.write_all(id.as_encoded_bytes())?;
    marker.as_file().sync_all()?;
    publish(marker, &receipt)?;
    if let Err(e) = publish(file, dest) {
        let _ = std::fs::remove_file(receipt);
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
pub(super) const SAMPLE: Binary = Binary {
    bytes: 6,
    sha256: "ef0a524e07664d8f9f4eb426ae3f4df8c49a3e3e37869a1fbc1a2057d0aef1da",
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Disconnected;

    impl Read for Disconnected {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::ErrorKind::ConnectionReset.into())
        }
    }

    #[test]
    fn failed_copy_is_cleaned_and_retry_publishes_once() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("speech.bin");
        let interrupted = b"TEST".as_slice().chain(Disconnected);
        let err = SAMPLE.stage(&dest, interrupted, || false).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::ConnectionReset);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        let bytes = b"SAMPLE".as_slice();
        let staged = SAMPLE.stage(&dest, bytes, || false).unwrap();
        assert!(!dest.exists());
        publish(staged, &dest).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), bytes);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn invalid_responses_leave_no_files() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("speech.bin");
        for payload in ["", "TEST", "SAMPLe", "SAMPLE+"] {
            let err = SAMPLE.stage(&dest, payload.as_bytes(), || false);
            assert_eq!(err.unwrap_err().kind(), io::ErrorKind::InvalidData);
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        }
    }

    #[test]
    fn publication_never_replaces_another_install_or_its_scratch() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("speech.bin");
        let other = dest.with_extension("part");
        fs::write(&other, b"OTHER").unwrap();
        let file = SAMPLE.stage(&dest, b"SAMPLE".as_slice(), || false).unwrap();
        fs::write(&dest, b"INSTALLED").unwrap();
        assert!(publish(file, &dest).is_err());
        assert_eq!(fs::read(&dest).unwrap(), b"INSTALLED");
        assert_eq!(fs::read(&other).unwrap(), b"OTHER");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
