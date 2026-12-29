import React, { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { copyReport, guidance, report, type Problem } from '../services/player-recovery';

interface Props {
    open: boolean;
    problems: Problem[];
    dismiss: (codes: Problem[]) => void;
    version: string;
    onClose: () => void;
    onSettings: () => void;
}
export default function PlayerHelp({ open, problems, dismiss, version, onClose, onSettings }: Props) {
    const [status, setStatus] = useState('');
    const preview = report(version, problems);
    const copy = useRef<symbol | null>(null);
    useEffect(() => {
        setStatus('');
        return () => {
            copy.current = null;
        };
    }, [preview, open]);
    return (
        <Dialog open={open} onClose={onClose} aria-labelledby="soak-player-help" fullWidth maxWidth="xs">
            <DialogTitle id="soak-player-help">Player help and recent alerts</DialogTitle>
            <DialogContent>
                <Stack spacing={2}>
                    {!problems.length && <Typography>No recent alerts.</Typography>}
                    {problems.map((code) => (
                        <div key={code}>
                            <Typography>{guidance[code]}</Typography>
                            <Button
                                onClick={() => {
                                    dismiss([code]);
                                    setStatus('');
                                }}
                            >
                                Dismiss {code}
                            </Button>
                        </div>
                    ))}
                    {!!problems.length && (
                        <Button
                            onClick={() => {
                                dismiss(problems);
                                setStatus('');
                            }}
                        >
                            Dismiss all alerts
                        </Button>
                    )}
                    <Typography variant="subtitle2">Missing subtitles</Typography>
                    <Typography>
                        Choose captions in the original player. If none appear, select a matching local subtitle file.
                    </Typography>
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
                    <Typography role="status">{status}</Typography>
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Close</Button>
            </DialogActions>
        </Dialog>
    );
}
