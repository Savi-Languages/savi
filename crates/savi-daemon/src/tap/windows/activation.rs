use super::*;

/// Drive `ActivateAudioInterfaceAsync` to a finished `IAudioClient`.
///
/// The call is asynchronous by contract even though it completes in
/// milliseconds, so this hands it a completion handler and waits on a
/// channel. Both `params` and `prop` stay alive until the result is read —
/// the blob is borrowed, not copied.
pub(super) fn activate_process_loopback_client(
    pid: u32,
) -> Result<IAudioClient, CaptureError> {
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                // The audio-emitting process is often a child (Chromium's
                // audio utility); including the tree is what makes tapping
                // "this process" mean what a user would expect.
                ProcessLoopbackMode:
                    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };

    // ManuallyDrop, and it is load-bearing.
    //
    // PROPVARIANT owns what it points at: its Drop calls PropVariantClear,
    // which for VT_BLOB hands pBlobData to CoTaskMemFree. pBlobData here is
    // `params` — a STACK local we are lending to the activation call, not
    // something the COM allocator ever handed out. Letting this drop normally
    // frees a stack address, corrupts the heap, and Windows kills the process
    // with STATUS_STACK_BUFFER_OVERRUN (0xC0000409) — no panic, no message,
    // just a dead daemon shortly after the first tap is spawned.
    //
    // The struct itself owns no heap memory, so forgoing the clear leaks
    // nothing. `params` outlives the call because the activation is awaited
    // below before this function returns.
    //
    // This went unseen for as long as it did because enumeration returned an
    // empty list (the S_FALSE bug), so no tap was ever spawned and this
    // function was never called.
    let mut prop = std::mem::ManuallyDrop::new(PROPVARIANT::default());
    unsafe {
        let inner = &mut prop.Anonymous.Anonymous;
        inner.vt = VT_BLOB;
        inner.Anonymous.blob = BLOB {
            cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
            pBlobData: &mut params as *mut _ as *mut u8,
        };
    }

    let (done_tx, done_rx) = std::sync::mpsc::sync_channel::<()>(1);
    let handler: IActivateAudioInterfaceCompletionHandler =
        ActivateHandler { done: done_tx }.into();

    let operation = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop),
            &handler,
        )
    }
    .map_err(|e| {
        com_err(
            "ActivateAudioInterfaceAsync (per-process loopback needs Windows \
             10 \
                 build 20348+)",
            e,
        )
    })?;

    done_rx.recv_timeout(START_TIMEOUT).map_err(|_| {
        unavailable(
            "the audio engine never finished activating the process tap",
        )
    })?;

    let mut result = HRESULT(0);
    let mut activated: Option<windows::core::IUnknown> = None;
    unsafe { operation.GetActivateResult(&mut result, &mut activated) }
        .map_err(|e| com_err("GetActivateResult", e))?;
    result
        .ok()
        .map_err(|e| com_err("process-loopback activation", e))?;
    activated
        .ok_or_else(|| {
            unavailable("process-loopback activation returned no interface")
        })?
        .cast::<IAudioClient>()
        .map_err(|e| com_err("QueryInterface(IAudioClient)", e))
}

/// Signals a channel when `ActivateAudioInterfaceAsync` completes. The
/// callback arrives on an engine thread, which is why this is a channel and
/// not a flag we spin on.
#[implement(IActivateAudioInterfaceCompletionHandler)]
struct ActivateHandler {
    done: SyncSender<()>,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivateHandler_Impl {
    fn ActivateCompleted(
        &self,
        _operation: Ref<'_, IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        // The result itself is read by the waiter through the operation it
        // already holds; this only says "you may look now".
        let _ = self.done.send(());
        Ok(())
    }
}
