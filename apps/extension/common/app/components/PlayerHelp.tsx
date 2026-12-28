import React, { useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { copyReport, guidance, report, type Problem } from '../services/player-recovery';

interface Props {
    open: boolean;
    problems: Problem[];
    dismiss: (codes: Problem[]) => void;
    version: string;
    onClose: () => void;
    onSettings: () => void;
    onFiles?: () => void;
    formats?: string;
    onUpdate?: () => void;
}
export default function PlayerHelp({
    open,
    problems,
    dismiss,
    version,
    onClose,
    onSettings,
    onFiles,
    formats,
    onUpdate,
}: Props) {
    const [status, setStatus] = useState('');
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
                    {formats && (
                        <Typography>
                            Supported files: {formats}. Playback also depends on your browser’s codecs.
                        </Typography>
                    )}
                    <Button
                        onClick={() => {
                            onClose();
                            onSettings();
                        }}
                    >
                        Check settings
                    </Button>
                    {onFiles && (
                        <Button
                            onClick={() => {
                                onClose();
                                onFiles();
                            }}
                        >
                            Reselect media and subtitles
                        </Button>
                    )}
                    {onUpdate && (
                        <Button
                            onClick={() => {
                                onClose();
                                onUpdate();
                            }}
                        >
                            Review pending update
                        </Button>
                    )}
                    <Typography variant="subtitle2">Report preview</Typography>
                    <Typography
                        component="pre"
                        sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}
                    >
                        {report(version, problems)}
                    </Typography>
                    <Button
                        onClick={async () =>
                            setStatus(
                                (await copyReport(version, problems))
                                    ? 'Report copied.'
                                    : 'Clipboard unavailable. Select and copy the preview above.'
                            )
                        }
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
