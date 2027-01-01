use std::io::{self, Read};
use std::path::Path;

/// The daemon observes the final name. A failed transfer must release its
/// own scratch file and leave a model installed by another writer alone.
pub(super) fn publish(
    dest: &Path,
    mut source: impl Read,
    expected: Option<u64>,
    minimum: u64,
) -> io::Result<u64> {
    let parent = dest.parent().unwrap_or_else(|| Path::new("."));
    let mut staged = tempfile::NamedTempFile::new_in(parent)?;
    let written = io::copy(&mut source, staged.as_file_mut())?;
    if let Some(size) = expected {
        if size != written {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("received {written} of {size} model bytes"),
            ));
        }
    }
    // An HTML error page can agree with its own content length.
    if written < minimum {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("implausibly small model ({written} bytes)"),
        ));
    }
    staged.as_file().sync_all()?;
    staged.persist_noclobber(dest).map_err(|e| e.error)?;
    Ok(written)
}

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
        let err = publish(&dest, interrupted, Some(8), 4).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::ConnectionReset);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        let bytes = b"SAMPLE".as_slice();
        assert_eq!(publish(&dest, bytes, Some(6), 4).unwrap(), 6);
        assert_eq!(fs::read(&dest).unwrap(), bytes);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn invalid_responses_leave_no_files() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("speech.bin");
        for (size, minimum) in [(Some(6), 4), (Some(3), 4), (Some(4), 5)] {
            let err = publish(&dest, b"TEST".as_slice(), size, minimum);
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
        fs::write(&dest, b"INSTALLED").unwrap();
        assert!(publish(&dest, b"TEST".as_slice(), None, 4).is_err());
        assert_eq!(fs::read(&dest).unwrap(), b"INSTALLED");
        assert_eq!(fs::read(&other).unwrap(), b"OTHER");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
