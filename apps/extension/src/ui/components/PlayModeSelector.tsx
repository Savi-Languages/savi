import React from 'react';
import { useTranslation } from 'react-i18next';
import Checkbox from '@mui/material/Checkbox';
import List from '@mui/material/List';
import MuiListItem, { type ListItemProps } from '@mui/material/ListItem';
import MuiListItemButton, { type ListItemButtonProps } from '@mui/material/ListItemButton';
import MuiListItemIcon, { type ListItemIconProps } from '@mui/material/ListItemIcon';
import Popover from '@mui/material/Popover';
import type { PopoverProps } from '@mui/material/Popover';
import { PlayMode } from '@/lib';
import MuiListItemText, { type ListItemTextProps } from '@mui/material/ListItemText';

interface Props extends PopoverProps {
    open: boolean;
    listStyle?: React.CSSProperties;
    anchorEl?: Element;
    selectedPlayModes: Set<PlayMode>;
    onPlayMode: (playMode: PlayMode) => void;
    onClose: () => void;
}

const ListItem = ({ children, ...props }: ListItemProps) => {
    return (
        <MuiListItem disablePadding dense {...props}>
            {children}
        </MuiListItem>
    );
};

const ListItemButton = ({ children, ...props }: ListItemButtonProps) => {
    return (
        <MuiListItemButton dense {...props}>
            {children}
        </MuiListItemButton>
    );
};

const ListItemIcon = ({ children, ...props }: ListItemIconProps) => {
    return (
        <MuiListItemIcon sx={{ minWidth: 'auto' }} {...props}>
            {children}
        </MuiListItemIcon>
    );
};

const ListItemText = ({ children, ...props }: ListItemTextProps) => {
    return (
        <MuiListItemText sx={{ whiteSpace: 'nowrap' }} {...props}>
            {children}
        </MuiListItemText>
    );
};

export default function PlayModeSelector({
    listStyle,
    selectedPlayModes,
    onPlayMode,
    open,
    anchorEl,
    onClose,
    ...restOfPopoverProps
}: Props) {
    const { t } = useTranslation();
    return (
        <Popover
            disableEnforceFocus={true}
            open={open}
            anchorEl={anchorEl}
            onClose={onClose}
            anchorOrigin={{
                vertical: 'top',
                horizontal: 'center',
            }}
            transformOrigin={{
                vertical: 'bottom',
                horizontal: 'center',
            }}
            {...restOfPopoverProps}
        >
            <List disablePadding dense sx={listStyle}>
                {[
                    { mode: PlayMode.normal, label: t('controls.normalMode') },
                    { mode: PlayMode.condensed, label: t('controls.condensedMode') },
                    { mode: PlayMode.fastForward, label: t('controls.fastForwardMode') },
                    { mode: PlayMode.autoPause, label: t('controls.autoPauseMode') },
                    { mode: PlayMode.repeat, label: t('controls.repeatMode') },
                ].map(({ mode, label }) => (
                    <ListItem key={mode} onClick={() => onPlayMode(mode)}>
                        <ListItemButton>
                            <ListItemIcon>
                                <Checkbox
                                    edge="start"
                                    checked={selectedPlayModes.has(mode)}
                                    disableRipple
                                    tabIndex={-1}
                                />
                            </ListItemIcon>
                            <ListItemText>{label}</ListItemText>
                        </ListItemButton>
                    </ListItem>
                ))}
            </List>
        </Popover>
    );
}
