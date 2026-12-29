import Paper from '@mui/material/Paper';
import AnkiCardField from './AnkiCardField';
import makeStyles from '@mui/styles/makeStyles';
import { SubtitleModel } from '@/lib';
import SubtitleTextImage from './SubtitleTextImage';
import { type Theme } from '@mui/material';

interface TextImageSetProps {
    selectedSubtitles: SubtitleModel[];
    width: number;
}

const useTextImageSetStyles = makeStyles<Theme>((theme) => ({
    root: {
        marginBottom: theme.spacing(1),
        padding: theme.spacing(1),
        backgroundColor: theme.palette.action.disabledBackground,
    },
}));

const TextImageSet = ({ selectedSubtitles, width }: TextImageSetProps) => {
    const classes = useTextImageSetStyles();

    if (selectedSubtitles.length === 0 || width <= 0) {
        return null;
    }

    return (
        <Paper className={classes.root}>
            {selectedSubtitles.map((s, index) => {
                return <SubtitleTextImage key={index} availableWidth={width} subtitle={s} scale={1} />;
            })}
        </Paper>
    );
};

interface Props {
    width: number;
    text: string;
    label: string;
    onChangeText: (text: string) => void;
    selectedSubtitles: SubtitleModel[];
}

export default function SentenceField({ width, text, label, onChangeText, selectedSubtitles }: Props) {
    return (
        <>
            <TextImageSet
                selectedSubtitles={selectedSubtitles.filter((s) => s.textImage !== undefined)}
                width={width}
            />
            <AnkiCardField
                multiline
                label={label}
                value={text}
                onChange={(e) => onChangeText(e.target.value)}
            />
        </>
    );
}
