#![cfg(not(feature = "bundled-lemmas"))]

use savi_core::analyzer::AnalyzerRegistry;
use savi_core::language_packs::{configure, required};
use std::fs;
use std::io::{self, Cursor};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

fn source(lang: &str) -> Vec<u8> {
    let file = format!("data/lemmatization-{lang}.txt");
    fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(file))
        .unwrap()
        .replace("\r\n", "\n")
        .replace('\n', "\r\n")
        .into_bytes()
}

fn check_word(reg: &AnalyzerRegistry, lang: &str, form: &str, lemma: &str) {
    let analyzer = reg.get(lang).unwrap();
    assert_eq!(analyzer.reportable_lemmas(form)[0].lemma, lemma);
}

fn restart(dir: &Path, expected: &str) {
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "desktop_packs"])
        .env("SAVI_TEST_PACK_DIR", dir)
        .env("SAVI_TEST_PACK_STATE", expected)
        .status()
        .unwrap();
    assert!(status.success());
}

#[test]
fn desktop_packs() {
    let reg = AnalyzerRegistry::new();
    if let Some(dir) = std::env::var_os("SAVI_TEST_PACK_DIR") {
        configure(dir.into()).unwrap();
        if std::env::var("SAVI_TEST_PACK_STATE").unwrap() == "corrupt" {
            assert!(reg.get("es").is_none());
            required("es")
                .unwrap()
                .install(|_| Ok(Cursor::new(source("es"))))
                .unwrap();
        }
        check_word(&reg, "es", "comió", "comer");
        assert!(reg.get("fr").is_none());
        return;
    }

    let dir = tempfile::tempdir().unwrap();
    configure(dir.path().to_owned()).unwrap();
    assert!(reg.get("en").is_some());
    for lang in ["ja", "en", "ko", "zh", "../es", ""] {
        assert!(required(lang).is_none());
    }
    for lang in ["es", "fr", "de"] {
        assert!(reg.get(lang).is_none());
    }
    let es = required("es").unwrap();
    let partial = Cursor::new(b"partial");
    assert!(es.install(|_| Ok(partial)).is_err());
    assert!(es.install(|_| Ok(io::repeat(0))).is_err());
    assert!(es.install(|_| Ok(Cursor::new(source("fr")))).is_err());
    assert!(reg.get("es").is_none());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);

    let transfers = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(|| {
                es.install(|url| {
                    assert!(url.ends_with("/lemmatization-es.txt"));
                    transfers.fetch_add(1, Ordering::Relaxed);
                    Ok(Cursor::new(source("es")))
                })
                .unwrap();
            });
        }
    });
    assert_eq!(transfers.load(Ordering::Relaxed), 1);
    check_word(&reg, "es", "comió", "comer");
    assert!(reg.get("fr").is_none());
    restart(dir.path(), "valid");
    let mut files = fs::read_dir(dir.path()).unwrap();
    fs::write(files.next().unwrap().unwrap().path(), b"damaged").unwrap();
    assert!(files.next().is_none());
    restart(dir.path(), "corrupt");
    restart(dir.path(), "valid");

    for (lang, form, lemma, enabled) in [
        ("fr", "mangeons", "manger", cfg!(feature = "fr")),
        ("de", "Bücher", "buch", cfg!(feature = "de")),
    ] {
        if enabled {
            let pack = required(lang).unwrap();
            pack.install(|_| Ok(Cursor::new(source(lang)))).unwrap();
            check_word(&reg, lang, form, lemma);
        } else {
            assert!(required(lang).is_none());
        }
    }
}
