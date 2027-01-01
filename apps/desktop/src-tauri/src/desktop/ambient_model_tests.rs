use super::*;
use model_file::SAMPLE;
use std::fs;

fn fixture(home: &Path) -> AmbientModel {
    let mut model = AmbientModel::new(home, None);
    model.supported = true;
    model.binary = SAMPLE;
    fs::create_dir_all(model.path.parent().unwrap()).unwrap();
    model
}

#[test]
fn no_request_on_start_or_without_consent() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    assert!(model
        .transfer::<io::Empty>(|| panic!("unexpected request"))
        .is_err());
    assert_eq!(model.state(*model.mode(), Some(6)), State::Missing);
    assert!(model.listen(true, |_| panic!("tap enabled")).is_err());
    assert!(!model.path.exists());
}

#[test]
fn space_and_platform_must_be_known_before_transfer() {
    let dir = tempfile::tempdir().unwrap();
    let mut model = fixture(dir.path());
    assert_eq!(model.state(Mode::Idle, None), State::UnknownSpace);
    assert_eq!(model.state(Mode::Idle, Some(5)), State::NoSpace);
    assert!(model.reserve(None).is_err());
    assert!(model.reserve(Some(5)).is_err());
    model.supported = false;
    assert_eq!(model.snapshot().state, State::Unsupported);
    assert!(model.reserve(Some(10)).is_err());
    assert!(model.begin().is_err());
    assert!(model
        .transfer::<io::Empty>(|| panic!("unexpected request"))
        .is_err());
}

#[test]
fn preflight_reports_real_space_on_supported_systems() {
    let dir = tempfile::tempdir().unwrap();
    let model = AmbientModel::new(dir.path(), None);
    let status = model.snapshot();
    assert_eq!(status.bytes, 487_601_967);
    if model.supported {
        assert!(status.free_bytes.is_some());
        assert!(matches!(status.state, State::Missing | State::NoSpace));
    } else {
        assert!(matches!(status.state, State::Unsupported));
    }
    assert!(!model.path.parent().unwrap().exists());
}

#[test]
fn cancellation_before_request_allows_a_clean_retry() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    model.reserve(Some(10)).unwrap();
    assert_eq!(model.snapshot().state, State::Installing);
    assert!(model.reserve(Some(10)).is_err());
    model.cancel();
    assert_eq!(model.snapshot().state, State::Cancelling);
    model.transfer::<io::Empty>(|| panic!("cancelled")).unwrap();
    assert!(!model.path.exists());
    model.reserve(Some(10)).unwrap();
    assert!(model.transfer(|| Ok(b"SAMPLe".as_slice())).is_err());
    assert!(!model.path.exists());
    model.reserve(Some(10)).unwrap();
    model.transfer(|| Ok(b"SAMPLE".as_slice())).unwrap();
    assert_eq!(model.snapshot().state, State::Installed);
    assert_eq!(fs::read(model.path()).unwrap(), b"SAMPLE");
}

struct CancelOnRead<'a>(&'a AmbientModel, &'a [u8], bool);
impl Read for CancelOnRead<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let n = self.1.read(out)?;
        if self.2 == (n == 0) {
            self.0.cancel();
        }
        Ok(n)
    }
}

#[test]
fn cancellation_during_copy_and_at_eof_never_publishes() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    for at_end in [false, true] {
        model.reserve(Some(10)).unwrap();
        model
            .transfer(|| Ok(CancelOnRead(&model, b"SAMPLE", at_end)))
            .unwrap();
        let parent = model.path.parent().unwrap();
        assert_eq!(fs::read_dir(parent).unwrap().count(), 0);
        assert!(model.listen(true, |_| panic!("tap enabled")).is_err());
    }
}

#[test]
fn installation_does_not_enable_capture_or_remove_during_listening() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    model.reserve(Some(6)).unwrap();
    assert!(model.listen(true, |_| panic!("tap enabled")).is_err());
    model.transfer(|| Ok(b"SAMPLE".as_slice())).unwrap();
    assert!(*model.mode() == Mode::Idle);
    let mut states = Vec::new();
    model.listen(true, |on| states.push(on)).unwrap();
    assert!(model.remove().is_err());
    assert!(model.path.exists());
    model.listen(false, |on| states.push(on)).unwrap();
    model.remove().unwrap();
    assert!(!model.path.exists());
    assert_eq!(model.snapshot().state, State::Restart);
    assert!(model.listen(true, |on| states.push(on)).is_err());
    assert_eq!(states, [true, false]);
    assert!(model.reserve(Some(10)).is_err());
    let restarted = fixture(dir.path());
    assert!(!restarted.path.exists());
    assert_eq!(restarted.state(Mode::Idle, Some(10)), State::Missing);
}

#[test]
fn reinstall_needs_a_new_choice_and_loads_only_once() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    model.reserve(Some(6)).unwrap();
    model.transfer(|| Ok(b"SAMPLE".as_slice())).unwrap();
    let old = model.snapshot().install_id.unwrap();
    model.remove().unwrap();
    let model = fixture(dir.path());
    model.reserve(Some(6)).unwrap();
    model.transfer(|| Ok(b"SAMPLE".as_slice())).unwrap();
    let id = model.snapshot().install_id.unwrap();
    assert_ne!(old, id);
    let fail = |_| panic!("tap enabled");
    assert!(model
        .set_listening(true, Some(&old), |_| panic!("stale choice"), fail)
        .is_err());
    assert!(model
        .set_listening(true, Some(&id), |_| false, fail)
        .is_err());
    assert!(*model.mode() == Mode::Idle);
    let mut loads = 0;
    for _ in 0..2 {
        model
            .set_listening(
                true,
                Some(&id),
                |_| {
                    loads += 1;
                    true
                },
                |on| assert!(on),
            )
            .unwrap();
        model.listen(false, |on| assert!(!on)).unwrap();
    }
    assert_eq!(loads, 1);
}

#[test]
fn unrelated_file_in_managed_location_is_never_ours() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    fs::write(model.path(), b"SAMPLe").unwrap();
    assert_eq!(model.snapshot().state, State::Invalid);
    assert!(model.listen(true, |_| panic!("tap enabled")).is_err());
    assert!(model.remove().is_err());
    assert_eq!(fs::read(model.path()).unwrap(), b"SAMPLe");
}

#[test]
fn same_length_substitution_is_never_loaded_or_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    model.reserve(Some(10)).unwrap();
    model.transfer(|| Ok(b"SAMPLE".as_slice())).unwrap();
    fs::write(model.path(), b"SAMPLe").unwrap();
    assert!(model.listen(true, |_| panic!("tap enabled")).is_err());
    assert!(model.remove().is_err());
    assert_eq!(fs::read(model.path()).unwrap(), b"SAMPLe");
}

#[cfg(unix)]
#[test]
fn symlinks_do_not_establish_ownership() {
    let dir = tempfile::tempdir().unwrap();
    let model = fixture(dir.path());
    let other = dir.path().join("mine");
    fs::write(&other, b"SAMPLE").unwrap();
    std::os::unix::fs::symlink(&other, model.path()).unwrap();
    assert_eq!(model.snapshot().state, State::Invalid);
    assert!(model.remove().is_err());
    assert!(model.listen(true, |_| panic!("tap enabled")).is_err());
    assert_eq!(fs::read(&other).unwrap(), b"SAMPLE");
}

#[test]
fn missing_and_existing_custom_paths_are_never_managed() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("models/ggml-small.bin");
    let custom = dir.path().join("my-model.bin");
    fs::create_dir_all(old.parent().unwrap()).unwrap();
    fs::write(&old, b"OLD").unwrap();
    for path in [old, custom.clone()] {
        let requested = (path == custom).then(|| path.clone());
        let mut model = AmbientModel::new(dir.path(), requested);
        model.supported = true;
        assert_eq!(model.path(), path);
        if path == custom {
            assert_eq!(model.snapshot().state, State::MissingCustom);
            assert!(model.begin().is_err());
            fs::write(&path, b"MINE").unwrap();
        }
        assert_eq!(model.snapshot().state, State::External);
        assert!(model.begin().is_err());
        assert!(model.remove().is_err());
        assert!(path.exists());
    }
}
