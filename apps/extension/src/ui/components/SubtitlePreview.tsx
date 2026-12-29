import { makeStyles } from '@mui/styles';
import { type Theme } from '@mui/material';
import { SubtitleSettings, textSubtitleSettingsForPreview } from '@/lib/settings';
import { computeStyles } from '@/lib/util';
import { subtitlePreviewBackground } from './subtitle-preview-background';
import '@/features/subtitles/subtitle-presentation.css';

interface Props {
    subtitleSettings: SubtitleSettings;
    text: string;
    track?: number;
    onTextChanged: (text: string) => void;
}

const useStyles = makeStyles<Theme>((theme) => ({
    subtitlePreview: {
        ...subtitlePreviewBackground(theme.palette.action.disabledBackground),
        marginTop: theme.spacing(1),
        marginBottom: theme.spacing(1),
        maxWidth: '100%',
        padding: 10,
    },
    subtitlePreviewInput: {
        border: 'none',
        width: '100%',
        textAlign: 'center',
        backgroundColor: 'rgba(0,0,0,0)',
        '&:focus': {
            outline: 'none',
        },
    },
}));

export default function SubtitlePreview({ subtitleSettings, text, track, onTextChanged }: Props) {
    const classes = useStyles();
    return (
        <div className={classes.subtitlePreview}>
            {textSubtitleSettingsForPreview(subtitleSettings, track).map((textSubtitleSettings, index) => (
                <input
                    key={index}
                    value={text}
                    className={
                        textSubtitleSettings.subtitleBlur
                            ? `${classes.subtitlePreviewInput} asbplayer-subtitles-blurred`
                            : classes.subtitlePreviewInput
                    }
                    style={computeStyles(textSubtitleSettings)}
                    onChange={(event) => onTextChanged(event.target.value)}
                />
            ))}
        </div>
    );
}
