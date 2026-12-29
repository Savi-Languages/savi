import React, { useCallback, useState } from 'react';
import { useTheme } from '@mui/material/styles';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Popover from '@mui/material/Popover';
import { AudioTrackModel, VideoTabModel } from '@/lib';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import useMediaQuery from '@mui/material/useMediaQuery';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import VideoElementFavicon from '../VideoElementFavicon';

interface SelectionPopoverProps {
    open: boolean;
    anchorEl?: Element;
    onClose: () => void;
}

function SelectionPopover({
    open,
    anchorEl,
    onClose,
    children,
}: SelectionPopoverProps & { children: React.ReactNode }) {
    return (
        <div>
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
            >
                <List>{children}</List>
            </Popover>
        </div>
    );
}

interface AudioTrackSelectorProps extends SelectionPopoverProps {
    audioTracks?: AudioTrackModel[];
    selectedAudioTrack?: string;
    onAudioTrackSelected: (id: string) => void;
}

export function AudioTrackSelector({
    open,
    anchorEl,
    audioTracks,
    selectedAudioTrack,
    onAudioTrackSelected,
    onClose,
}: AudioTrackSelectorProps) {
    if (!audioTracks || audioTracks.length === 0) {
        return null;
    }

    const list = audioTracks.map((t) => {
        return (
            <ListItem key={t.id} disablePadding onClick={() => onAudioTrackSelected(t.id)}>
                <ListItemButton selected={t.id === selectedAudioTrack}>
                    <ListItemText>
                        {t.language} {t.label}
                    </ListItemText>
                </ListItemButton>
            </ListItem>
        );
    });

    return (
        <SelectionPopover open={open} anchorEl={anchorEl} onClose={onClose}>
            {list}
        </SelectionPopover>
    );
}

interface TabSelectorProps extends SelectionPopoverProps {
    tabs?: VideoTabModel[];
    selectedTab?: VideoTabModel;
    onTabSelected: (tab: VideoTabModel) => void;
}

export function TabSelector({ open, anchorEl, onClose, tabs, selectedTab, onTabSelected }: TabSelectorProps) {
    if (!tabs || tabs.length === 0) {
        return null;
    }

    const list = tabs.map((t) => {
        return (
            <ListItem key={`${t.id}:${t.src}`} disablePadding onClick={() => onTabSelected(t)}>
                <ListItemButton selected={selectedTab && t.id === selectedTab.id && t.src === selectedTab.src}>
                    <VideoElementFavicon videoElement={t} /> {t.title}
                </ListItemButton>
            </ListItem>
        );
    });

    return (
        <SelectionPopover open={open} anchorEl={anchorEl} onClose={onClose}>
            {list}
        </SelectionPopover>
    );
}

interface ResponsiveButtonGroupProps {
    children: React.ReactNode[];
}

export const ResponsiveButtonGroup = ({ children }: ResponsiveButtonGroupProps) => {
    const theme = useTheme();
    const isSmallScreen = useMediaQuery(theme.breakpoints.down(600));
    const [anchorEl, setAnchorEl] = React.useState<HTMLButtonElement>();

    const handleCloseMenu = () => {
        setAnchorEl(undefined);
    };

    const handleOpenMenu = (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
        setAnchorEl(e.currentTarget);
    };

    const anchorExists = anchorEl !== undefined && document.body.contains(anchorEl);
    const definedChildren = children.filter((c) => c !== undefined && c !== false);

    if (isSmallScreen && definedChildren.length > 1) {
        return (
            <>
                <Grid item>
                    <IconButton color="inherit" onClick={handleOpenMenu}>
                        <MoreVertIcon />
                    </IconButton>
                </Grid>
                <Menu anchorEl={anchorExists ? anchorEl : undefined} open={anchorExists} onClose={handleCloseMenu}>
                    {definedChildren.map((child, i) => {
                        return <MenuItem key={i}>{child}</MenuItem>;
                    })}
                </Menu>
            </>
        );
    }

    return (
        <>
            {children.map((child, i) => {
                return (
                    <Grid item key={i}>
                        {child}
                    </Grid>
                );
            })}
        </>
    );
};

export function useControlMenu() {
    const [anchorEl, setAnchorEl] = useState<Element>();
    const openMenu = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        setAnchorEl(event.currentTarget);
    }, []);
    const closeMenu = useCallback(() => setAnchorEl(undefined), []);

    return { anchorEl, openMenu, closeMenu };
}
