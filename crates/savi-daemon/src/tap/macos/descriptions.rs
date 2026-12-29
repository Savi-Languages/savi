use super::*;

/// Builds `[[CATapDescription alloc] initMonoGlobalTapButExcludeProcesses:@[]]`
/// — a private mono mixdown of all system audio. Mono halves downstream work
/// and Whisper wants mono anyway. Caller must `release` the returned object.
pub(super) fn new_global_tap_description() -> Result<*mut c_void, CaptureError>
{
    unsafe {
        let class = ffi::objc_getClass(c"CATapDescription".as_ptr());
        if class.is_null() {
            return Err(unavailable(
                "CATapDescription unavailable (Core Audio process taps need \
                     macOS 14.4+)",
            ));
        }
        let alloc = ffi::send0(class, ffi::sel(c"alloc"));
        if alloc.is_null() {
            return Err(unavailable("CATapDescription alloc returned nil"));
        }
        // Toll-free bridged empty NSArray: exclude nothing = tap everything.
        let excluded: CFArray<CFType> = CFArray::from_CFTypes(&[]);
        let desc = ffi::send1(
            alloc,
            ffi::sel(c"initMonoGlobalTapButExcludeProcesses:"),
            excluded.as_concrete_TypeRef() as *mut c_void,
        );
        if desc.is_null() {
            return Err(unavailable("CATapDescription init returned nil"));
        }
        let name = CFString::new("Savi system audio tap");
        ffi::send1_void(
            desc,
            ffi::sel(c"setName:"),
            name.as_concrete_TypeRef() as *mut c_void,
        );
        // Private taps are invisible to other audio clients. Tolerate either
        // setter spelling; a non-private tap still works if both miss.
        for setter in [ffi::sel(c"setPrivate:"), ffi::sel(c"setIsPrivate:")] {
            if ffi::responds_to(desc, setter) {
                ffi::send_bool_void(desc, setter, true);
                break;
            }
        }
        Ok(desc)
    }
}

/// Builds `[[CATapDescription alloc] initMonoMixdownOfProcesses:@[...]]` — a
/// private mono mixdown of ONLY the given process objects (SV-18: the browser
/// family), so other apps' audio never enters the capture path. Caller must
/// `release` the returned object.
pub(super) fn new_process_tap_description(
    processes: &[ffi::AudioObjectID],
) -> Result<*mut c_void, CaptureError> {
    unsafe {
        let class = ffi::objc_getClass(c"CATapDescription".as_ptr());
        if class.is_null() {
            return Err(unavailable(
                "CATapDescription unavailable (Core Audio process taps need \
                     macOS 14.4+)",
            ));
        }
        let alloc = ffi::send0(class, ffi::sel(c"alloc"));
        if alloc.is_null() {
            return Err(unavailable("CATapDescription alloc returned nil"));
        }
        // Toll-free bridged NSArray<NSNumber*> of process object ids.
        let numbers: Vec<CFNumber> = processes
            .iter()
            .map(|id| CFNumber::from(*id as i64))
            .collect();
        let included = CFArray::from_CFTypes(
            &numbers.iter().map(|n| n.as_CFType()).collect::<Vec<_>>(),
        );
        let desc = ffi::send1(
            alloc,
            ffi::sel(c"initMonoMixdownOfProcesses:"),
            included.as_concrete_TypeRef() as *mut c_void,
        );
        if desc.is_null() {
            return Err(unavailable("CATapDescription init returned nil"));
        }
        let name = CFString::new("Savi browser audio tap");
        ffi::send1_void(
            desc,
            ffi::sel(c"setName:"),
            name.as_concrete_TypeRef() as *mut c_void,
        );
        for setter in [ffi::sel(c"setPrivate:"), ffi::sel(c"setIsPrivate:")] {
            if ffi::responds_to(desc, setter) {
                ffi::send_bool_void(desc, setter, true);
                break;
            }
        }
        Ok(desc)
    }
}

/// Aggregate-device description. String keys mirror the AudioHardware.h
/// constants (kAudioAggregateDevice…Key / kAudioSubTapUIDKey etc.), which
/// are plain CFStrings we'd otherwise have to look up at runtime.
pub(super) fn aggregate_description(
    tap_uid: &CFString,
    output_uid: &CFString,
) -> CFDictionary<CFString, CFType> {
    let sub_tap = CFDictionary::from_CFType_pairs(&[
        // kAudioSubTapUIDKey
        (CFString::from_static_string("uid"), tap_uid.as_CFType()),
        // kAudioSubTapDriftCompensationKey
        (
            CFString::from_static_string("drift"),
            CFBoolean::true_value().as_CFType(),
        ),
    ]);
    let sub_device = CFDictionary::from_CFType_pairs(&[
        // kAudioSubDeviceUIDKey
        (CFString::from_static_string("uid"), output_uid.as_CFType()),
    ]);
    CFDictionary::from_CFType_pairs(&[
        // kAudioAggregateDeviceUIDKey — must be unique per instance
        (
            CFString::from_static_string("uid"),
            CFString::new(&format!("savi-tap-agg-{}", uuid::Uuid::new_v4()))
                .as_CFType(),
        ),
        // kAudioAggregateDeviceNameKey
        (
            CFString::from_static_string("name"),
            CFString::from_static_string("Savi system audio capture")
                .as_CFType(),
        ),
        // kAudioAggregateDeviceIsPrivateKey — hidden from other processes
        (
            CFString::from_static_string("private"),
            CFBoolean::true_value().as_CFType(),
        ),
        // kAudioAggregateDeviceIsStackedKey
        (
            CFString::from_static_string("stacked"),
            CFBoolean::false_value().as_CFType(),
        ),
        // kAudioAggregateDeviceTapAutoStartKey
        (
            CFString::from_static_string("tapautostart"),
            CFBoolean::true_value().as_CFType(),
        ),
        // kAudioAggregateDeviceMainSubDeviceKey — the clock source
        (
            CFString::from_static_string("master"),
            output_uid.as_CFType(),
        ),
        // kAudioAggregateDeviceSubDeviceListKey
        (
            CFString::from_static_string("subdevices"),
            CFArray::from_CFTypes(&[sub_device.as_CFType()]).as_CFType(),
        ),
        // kAudioAggregateDeviceTapListKey
        (
            CFString::from_static_string("taps"),
            CFArray::from_CFTypes(&[sub_tap.as_CFType()]).as_CFType(),
        ),
    ])
}
