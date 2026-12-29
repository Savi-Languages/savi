import type { ReactNode } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import IconButton from '@mui/material/IconButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';

interface DialogToolbarProps {
    title: ReactNode;
    onClose: () => void;
    closeDisabled?: boolean;
    noWrap?: boolean;
}

export default function DialogToolbar({ title, onClose, closeDisabled, noWrap }: DialogToolbarProps) {
    return (
        <Toolbar>
            <Typography variant="h6" sx={{ flexGrow: 1 }} noWrap={noWrap}>
                {title}
            </Typography>
            <IconButton edge="end" onClick={onClose} disabled={closeDisabled}>
                <CloseIcon />
            </IconButton>
        </Toolbar>
    );
}
