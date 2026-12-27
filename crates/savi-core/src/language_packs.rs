//! Offline word-form tables. Only the desktop host may initiate a transfer.

use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, OnceLock};

const BASE: &str = concat!(
    "https://raw.githubusercontent.com/michmech/lemmatization-lists/",
    "943c9d5f04ed714d9a76970fdb00437e94bb9afb/lemmatization-"
);
static ROOT: OnceLock<PathBuf> = OnceLock::new();

pub fn configure(directory: PathBuf) -> Result<(), PathBuf> {
    ROOT.set(directory)
}

pub struct Pack {
    lang: &'static str,
    bytes: u64,
    digest: &'static str,
    text: OnceLock<String>,
    restore: Once,
    writer: Mutex<()>,
}

static PACKS: [Pack; 3] = [
    Pack::new(
        "es",
        11_141_155,
        "75a5fa5805ca97a37f972e1e3782f8f5f7922b571d6e62738c87707aaf5fae84",
    ),
    Pack::new(
        "fr",
        4_956_559,
        "8042b7aff5b5305c0d21ab68b00436955b8cb7cc61e3010ec5de69c7312d658d",
    ),
    Pack::new(
        "de",
        9_181_798,
        "3237a9abce63144c77ca018f632b002c0d45f4d547e0407cb49e5c801b5e0a0f",
    ),
];

pub fn required(lang: &str) -> Option<&'static Pack> {
    if cfg!(any(feature = "bundled-lemmas", test)) {
        return None;
    }
    if (lang == "fr" && !cfg!(feature = "fr"))
        || (lang == "de" && !cfg!(feature = "de"))
    {
        return None;
    }
    PACKS.iter().find(|p| p.lang == lang)
}

impl Pack {
    const fn new(lang: &'static str, bytes: u64, digest: &'static str) -> Self {
        Self {
            lang,
            bytes,
            digest,
            text: OnceLock::new(),
            restore: Once::new(),
            writer: Mutex::new(()),
        }
    }

    pub fn bytes(&self) -> u64 {
        self.bytes
    }

    fn path(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}-{}.txt", self.lang, self.digest))
    }

    fn verify(&self, stream: impl Read) -> io::Result<String> {
        let mut raw = String::new();
        stream.take(self.bytes + 1).read_to_string(&mut raw)?;
        if raw.len() as u64 <= self.bytes {
            let text = raw.replace("\r\n", "\n");
            let hash = Sha256::digest(text.as_bytes());
            if format!("{hash:x}") == self.digest {
                return Ok(text);
            }
        }
        Err(io::Error::new(io::ErrorKind::InvalidData, "invalid pack"))
    }

    pub fn ready(&self) -> bool {
        if let Some(dir) = ROOT.get() {
            self.restore.call_once(|| {
                if let Ok(text) = self.read_cached(dir) {
                    let _ = self.text.set(text);
                }
            });
        }
        self.text.get().is_some()
    }

    fn read_cached(&self, dir: &Path) -> io::Result<String> {
        self.verify(File::open(self.path(dir))?)
    }

    /// Publish only after verification and a same-directory atomic rename.
    pub fn install<R: Read>(
        &self,
        fetch: impl FnOnce(&str) -> io::Result<R>,
    ) -> io::Result<()> {
        let _guard = self.writer.lock().map_err(|_| {
            io::Error::other("language pack writer unavailable")
        })?;
        let dir = ROOT.get().ok_or_else(|| {
            io::Error::other("language pack directory unavailable")
        })?;
        if self.ready() {
            return Ok(());
        }
        let url = format!("{BASE}{}.txt", self.lang);
        let text = self.verify(fetch(&url)?)?;
        fs::create_dir_all(dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        temp.write_all(text.as_bytes())?;
        temp.as_file().sync_all()?;
        temp.persist(self.path(dir)).map_err(|e| e.error)?;
        let _ = self.text.set(text);
        Ok(())
    }
}

#[cfg(not(any(test, feature = "bundled-lemmas")))]
pub(crate) fn table(lang: &str) -> &'static str {
    required(lang)
        .and_then(|p| p.text.get())
        .expect("registry checks pack availability before creating an analyzer")
}

#[cfg(any(test, feature = "bundled-lemmas"))]
pub(crate) fn table(lang: &str) -> &'static str {
    match lang {
        "es" => include_str!("../data/lemmatization-es.txt"),
        #[cfg(feature = "fr")]
        "fr" => include_str!("../data/lemmatization-fr.txt"),
        #[cfg(feature = "de")]
        "de" => include_str!("../data/lemmatization-de.txt"),
        _ => unreachable!(),
    }
}
