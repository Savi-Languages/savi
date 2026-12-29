import React, { useCallback, useState, useRef } from 'react';
import { makeStyles } from '@mui/styles';
import { type Theme } from '@mui/material';

const useProgressBarStyles = makeStyles<Theme>((theme) => ({
    root: {
        height: 10,
        position: 'relative',
    },
    container: {
        height: 10,
        pointerEvents: 'auto',
        display: 'flex',
        justifyContent: 'center',
        flexDirection: 'column',
        position: 'absolute',
        width: 'calc(100% - 20px)',
        marginLeft: 10,
    },
    mouseEventListener: {
        zIndex: 1,
        height: 10,
        cursor: 'pointer',
        pointerEvents: 'auto',
        position: 'absolute',
        width: '100%',
    },
    preview: {
        position: 'absolute',
        backgroundColor: 'grey',
        borderRadius: 5,
        height: 79,
        top: -90,
        zIndex: -1,
    },
    thumbnail: {
        height: 79,
        borderRadius: 5,
    },
    fillContainer: {
        background: 'rgba(30,30,30,0.7)',
        width: '100%',
        height: 5,
        position: 'relative',
    },
    fillContainerThick: {
        transition: theme.transitions.create('height', {
            easing: theme.transitions.easing.easeInOut,
            duration: 50,
        }),
        height: 8,
    },
    fill: {
        background: 'linear-gradient(to left, #ff1f62, #49007a)',
        height: '100%',
    },
    handleContainer: {
        position: 'absolute',
        display: 'flex',
        justifyContent: 'center',
        flexDirection: 'column',
        height: '100%',
        bottom: 0,
    },
    handle: {
        borderRadius: '50%',
        width: 16,
        height: 16,
        opacity: 0,
        left: -8,
        background: 'white',
        position: 'absolute',
    },
    handleOn: {
        opacity: 1,
        transition: theme.transitions.create('opacity', {
            easing: theme.transitions.easing.easeInOut,
            duration: theme.transitions.duration.shortest,
        }),
    },
}));

function elementWidth(element: HTMLElement) {
    const rect = element.getBoundingClientRect();
    return rect.right - rect.left;
}

interface ProgressBarProps {
    onSeek: (progress: number) => void;
    onSeekPreview?: (progress: number) => string | undefined;
    value: number;
    videoHeight: number | undefined;
    videoWidth: number | undefined;
    previewEnabled: boolean;
}

export function ProgressBar({
    onSeek,
    onSeekPreview,
    value,
    videoHeight,
    videoWidth,
    previewEnabled,
}: ProgressBarProps) {
    const classes = useProgressBarStyles();
    const [mouseOver, setMouseOver] = useState(false);
    const containerRef = useRef(null);
    // x position of mouse
    const [hoverX, setHoverX] = useState(0);
    const [thumbnailSrc, setThumbnailSrc] = useState<string | undefined>(undefined);

    // calculate width of thumbnail based on aspect ratio of video
    if (videoHeight && videoWidth) {
        videoWidth = Math.round((videoWidth / videoHeight) * 79);
    }

    const handleClick = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            const rect = e.currentTarget.getBoundingClientRect();
            // Account for margins by subtracting 10 from left/right sides
            const width = rect.right - rect.left - 20;
            const progress = Math.min(1, Math.max(0, (e.pageX - rect.left - 10) / width));
            onSeek(progress);
        },
        [onSeek]
    );

    const handleMouseOver = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            setMouseOver(true);
            if (onSeekPreview == undefined) return;
            const rect = e.currentTarget.getBoundingClientRect();
            // Account for margins by subtracting 10 from left/right sides
            const width = rect.right - rect.left - 20;
            const progress = Math.min(1, Math.max(0, (e.pageX - rect.left - 10) / width));
            const positionInPixels = progress * width;
            // subtract to center the mouse in the center of the preview box
            setHoverX(positionInPixels - 145 / 2 + 10);

            const previewSrc = onSeekPreview(progress);
            if (previewSrc) {
                setThumbnailSrc(previewSrc);
            }
        },
        [onSeekPreview]
    );

    const handleMouseOut = useCallback(() => setMouseOver(false), []);
    const progressWidth =
        Number.isFinite(value) && containerRef.current ? (elementWidth(containerRef.current) * value) / 100 : 0;
    const fillStyle = { width: progressWidth };
    const handleStyle = { marginLeft: progressWidth };
    const fillContainerClassName = mouseOver
        ? classes.fillContainer + ' ' + classes.fillContainerThick
        : classes.fillContainer;
    const handleClassName = mouseOver ? classes.handle + ' ' + classes.handleOn : classes.handle;

    return (
        <div className={classes.root}>
            {mouseOver && (
                <div
                    style={{ left: hoverX, width: videoWidth ?? 145, display: previewEnabled ? 'block' : 'none' }}
                    className={classes.preview}
                >
                    <img src={thumbnailSrc} className={classes.thumbnail} style={{ width: videoWidth ?? 145 }} />
                </div>
            )}
            <div ref={containerRef} className={classes.container}>
                <div className={fillContainerClassName}>
                    <div className={classes.fill} style={fillStyle}></div>
                    <div className={classes.handleContainer}>
                        <div className={handleClassName} style={handleStyle} />
                    </div>
                </div>
            </div>
            <div
                className={classes.mouseEventListener}
                onClick={handleClick}
                onMouseMove={handleMouseOver}
                onMouseOut={handleMouseOut}
            ></div>
        </div>
    );
}
