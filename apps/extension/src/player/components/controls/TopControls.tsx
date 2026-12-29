import { useTranslation } from 'react-i18next';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import CloseIcon from '@mui/icons-material/Close';
import FolderIcon from '@mui/icons-material/Folder';
import Fade from '@mui/material/Fade';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import AspectRatioIcon from '@mui/icons-material/AspectRatio';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import Tooltip from '@/ui/components/Tooltip';
import type { ControlsProps } from './types';
import type { useControlStyles } from './styles';

interface TopControlsProps {
    controls: Pick<
        ControlsProps,
        | 'closeEnabled'
        | 'onClose'
        | 'onLoadFiles'
        | 'theaterModeToggleEnabled'
        | 'theaterModeEnabled'
        | 'onTheaterModeToggle'
        | 'fullscreenEnabled'
        | 'fullscreen'
        | 'onFullscreenToggle'
        | 'hideSubtitlePlayerToggleEnabled'
        | 'subtitlePlayerHidden'
        | 'onHideSubtitlePlayerToggle'
    >;
    show: boolean;
    classes: ReturnType<typeof useControlStyles>;
    onMouseOver: () => void;
    onMouseOut: () => void;
}

export function TopControls({ controls, show, classes, onMouseOver, onMouseOut }: TopControlsProps) {
    const { t } = useTranslation();
    const {
        closeEnabled,
        onClose,
        onLoadFiles,
        theaterModeToggleEnabled,
        theaterModeEnabled,
        onTheaterModeToggle,
        fullscreenEnabled,
        fullscreen,
        onFullscreenToggle,
        hideSubtitlePlayerToggleEnabled,
        subtitlePlayerHidden,
        onHideSubtitlePlayerToggle,
    } = controls;

    return (
        <Fade in={show} timeout={200}>
            <Grid container style={{ position: 'absolute', top: 0 }}>
                <Grid item>
                    {closeEnabled && (
                        <Tooltip title={t('controls.unloadVideo')!}>
                            <IconButton
                                color="inherit"
                                className={classes.topButton}
                                onClick={onClose}
                                onMouseOver={onMouseOver}
                                onMouseOut={onMouseOut}
                            >
                                <CloseIcon />
                            </IconButton>
                        </Tooltip>
                    )}
                </Grid>
                {onLoadFiles && (
                    <Grid item>
                        <IconButton
                            color="inherit"
                            className={classes.topButton}
                            onClick={onLoadFiles}
                            onMouseOver={onMouseOver}
                            onMouseOut={onMouseOut}
                        >
                            <FolderIcon />
                        </IconButton>
                    </Grid>
                )}
                <Grid item style={{ flexGrow: 1 }} />
                <Grid item>
                    {theaterModeToggleEnabled && (
                        <Tooltip title={t('controls.toggleTheaterMode')!}>
                            <IconButton
                                color="inherit"
                                className={theaterModeEnabled ? classes.topButton : classes.inactiveTopButton}
                                onClick={onTheaterModeToggle}
                                onMouseOver={onMouseOver}
                                onMouseOut={onMouseOut}
                            >
                                <AspectRatioIcon />
                            </IconButton>
                        </Tooltip>
                    )}
                    {fullscreenEnabled && (
                        <Tooltip title={t('controls.toggleFullscreen')!}>
                            <IconButton color="inherit" onClick={onFullscreenToggle}>
                                {fullscreen ? (
                                    <FullscreenExitIcon className={classes.topButton} />
                                ) : (
                                    <FullscreenIcon className={classes.topButton} />
                                )}
                            </IconButton>
                        </Tooltip>
                    )}
                    {hideSubtitlePlayerToggleEnabled && (
                        <Tooltip
                            title={
                                subtitlePlayerHidden
                                    ? t('controls.showSubtitlePlayer')!
                                    : t('controls.hideSubtitlePlayer')!
                            }
                        >
                            <IconButton
                                color="inherit"
                                className={classes.topButton}
                                onClick={onHideSubtitlePlayerToggle}
                                onMouseOver={onMouseOver}
                                onMouseOut={onMouseOut}
                            >
                                {subtitlePlayerHidden ? <ArrowBackIcon /> : <ArrowForwardIcon />}
                            </IconButton>
                        </Tooltip>
                    )}
                </Grid>
            </Grid>
        </Fade>
    );
}
