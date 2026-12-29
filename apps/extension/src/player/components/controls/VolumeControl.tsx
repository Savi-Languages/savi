import React from 'react';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { VolumeSlider, type useControlStyles } from './styles';

interface VolumeControlProps {
    classes: ReturnType<typeof useControlStyles>;
    showVolumeBar: boolean;
    volume: number;
    onMouseOver: () => void;
    onMouseOut: () => void;
    onToggle: () => void;
    onChange: (event: Event, value: number | number[]) => void;
    onChangeCommitted: (event: Event | React.SyntheticEvent, value: number | number[]) => void;
}

export function VolumeControl({
    classes,
    showVolumeBar,
    volume,
    onMouseOver,
    onMouseOut,
    onToggle,
    onChange,
    onChangeCommitted,
}: VolumeControlProps) {
    return (
        <Grid
            item
            onMouseOver={onMouseOver}
            onMouseOut={onMouseOut}
            className={showVolumeBar ? classes.volumeInputContainerShown : classes.volumeInputContainerHidden}
        >
            <Grid container spacing={0} direction="row" wrap="nowrap">
                <Grid item>
                    <IconButton color="inherit" onClick={onToggle}>
                        {volume === 0 ? <VolumeOffIcon /> : <VolumeUpIcon />}
                    </IconButton>
                </Grid>
                <Grid
                    item
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'center',
                    }}
                >
                    <VolumeSlider
                        onChange={onChange}
                        onChangeCommitted={onChangeCommitted}
                        value={volume}
                        defaultValue={100}
                        classes={{
                            root: showVolumeBar ? classes.volumeInputShown : classes.volumeInputHidden,
                            thumb: showVolumeBar ? classes.volumeInputThumbShown : classes.volumeInputThumbHidden,
                        }}
                    />
                </Grid>
            </Grid>
        </Grid>
    );
}
