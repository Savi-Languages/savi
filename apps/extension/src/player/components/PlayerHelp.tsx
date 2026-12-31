import React, { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import {
    copyReport,
    guidance,
    recoveryActions,
    report,
    subtitleFormats,
    type Problem,
} from '../services/player-recovery';

interface Props {
    open: boolean;
    problems: Problem[];
    dismiss: (codes: Problem[]) => Promise<void> | void;
    onRecover: (code: Problem) => Promise<string | void>;
    version: string;
    onClose: () => void;
    onSettings: () => void;
}
export default function PlayerHelp({ open, problems, dismiss, version, onClose, onSettings, onRecover }: Props) {
    const [status, setStatus] = useState('');
    const [feedback, setFeedback] = useState<{ code?: Problem; text: string }>();
    const action = useRef<symbol | null>(null);
    const preview = report(version, problems);
    const copy = useRef<symbol | null>(null);
    const copyFeedback = useRef<HTMLParagraphElement>(null);
    useEffect(() => {
        if (status) copyFeedback.current?.scrollIntoView?.({ block: 'nearest' });
    }, [status]);
    useEffect(() => {
        setStatus('');
        setFeedback(undefined);
        return () => {
            copy.current = null;
            action.current = null;
        };
    }, [preview, open]);
    const handleAlert = async (codes: Problem[], recover = false) => {
        const request = Symbol();
        const code = codes.length === 1 ? codes[0] : undefined;
        action.current = request;
        setFeedback(undefined);
        try {
            const text = recover && code ? await onRecover(code) : await dismiss(codes);
            if (action.current === request && text) setFeedback({ code, text });
        } catch {
            if (action.current !== request) return;
            const text = !recover
                ? 'Could not dismiss alerts. Please retry.'
                : code === 'subtitles'
                  ? 'Could not reach the video. Reopen its tab and try again.'
                  : 'Action unavailable. Reopen the extension and try again.';
            setFeedback({ code, text });
        }
    };
    return (
        <Dialog open={open} onClose={onClose} aria-labelledby="soak-player-help" fullWidth maxWidth="xs">
            <DialogTitle id="soak-player-help">Player help and recent alerts</DialogTitle>
            <DialogContent>
                <Stack spacing={2}>
                    {!problems.length && <Typography>No recent alerts.</Typography>}
                    {problems.map((code) => (
                        <div key={code}>
                            <Typography>{guidance[code]}</Typography>
                            <Button onClick={() => handleAlert([code], true)}>{recoveryActions[code]}</Button>
                            <Button onClick={() => handleAlert([code])}>Dismiss {code}</Button>
                            {feedback?.code === code && <Typography role="status">{feedback.text}</Typography>}
                        </div>
                    ))}
                    {!!problems.length && <Button onClick={() => handleAlert(problems)}>Dismiss all alerts</Button>}
                    {feedback && !feedback.code && <Typography role="status">{feedback.text}</Typography>}
                    <Typography variant="subtitle2">Missing subtitles</Typography>
                    <Typography>
                        Choose captions in the original player. If none appear, use the track picker to open a local
                        file. If file access expired, reopen the media, allow file access and reselect your subtitle
                        file.
                    </Typography>
                    <Typography variant="subtitle2">Supported subtitle formats</Typography>
                    <Typography>{subtitleFormats.join(', ')}</Typography>
                    <Button
                        onClick={() => {
                            onClose();
                            onSettings();
                        }}
                    >
                        Check settings
                    </Button>
                    <Typography variant="subtitle2">Report preview</Typography>
                    <Typography
                        component="pre"
                        sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}
                    >
                        {preview}
                    </Typography>
                    <Button
                        onClick={async () => {
                            const request = Symbol();
                            copy.current = request;
                            setStatus('');
                            const copied = await copyReport(version, problems);
                            if (request === copy.current)
                                setStatus(
                                    copied
                                        ? 'Report copied.'
                                        : 'Clipboard unavailable. Select and copy the preview above.'
                                );
                        }}
                    >
                        Copy report
                    </Button>
                    <Typography ref={copyFeedback} role="status" sx={{ scrollMarginBottom: 8 }}>
                        {status}
                    </Typography>
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Close</Button>
            </DialogActions>
        </Dialog>
    );
}
