use super::*;

/// Render an OSStatus with its fourcc spelling when printable, e.g.
/// `1852797029 ('nope')` — Core Audio errors are usually fourcc codes.
pub(super) fn status_desc(status: i32) -> String {
    let bytes = (status as u32).to_be_bytes();
    if bytes.iter().all(|b| b.is_ascii_graphic() || *b == b' ') {
        format!("{} ('{}')", status, String::from_utf8_lossy(&bytes))
    } else {
        status.to_string()
    }
}

pub(super) fn get_property<T: Copy>(
    object: ffi::AudioObjectID,
    selector: u32,
    init: T,
) -> Result<T, CaptureError> {
    let address = ffi::AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: ffi::kAudioObjectPropertyScopeGlobal,
        mElement: ffi::kAudioObjectPropertyElementMain,
    };
    let mut value = init;
    let mut size = std::mem::size_of::<T>() as u32;
    let status = unsafe {
        ffi::AudioObjectGetPropertyData(
            object,
            &address,
            0,
            std::ptr::null(),
            &mut size,
            &mut value as *mut T as *mut c_void,
        )
    };
    if status != 0 {
        return Err(unavailable(format!(
            "AudioObjectGetPropertyData({}) failed: {}",
            status_desc(selector as i32),
            status_desc(status)
        )));
    }
    Ok(value)
}

pub(super) fn get_string_property(
    object: ffi::AudioObjectID,
    selector: u32,
) -> Result<CFString, CaptureError> {
    let raw: CFStringRef = get_property(object, selector, std::ptr::null())?;
    if raw.is_null() {
        return Err(unavailable("Core Audio returned a null string property"));
    }
    // Property data CFTypes follow the create rule: the caller owns them.
    Ok(unsafe { CFString::wrap_under_create_rule(raw) })
}
