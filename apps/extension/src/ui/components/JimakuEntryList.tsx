import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import type { JimakuEntry } from '@/features/subtitles/subtitle-sources';

type Entry = Pick<JimakuEntry, 'id' | 'name'>;

interface JimakuEntryListProps {
    entries: readonly Entry[];
    onSelect: (entry: Entry) => void;
    disabled: boolean;
    emptyMessage?: string;
}

export default function JimakuEntryList({ entries, onSelect, disabled, emptyMessage }: JimakuEntryListProps) {
    return (
        <List
            dense
            sx={{
                maxHeight: 220,
                overflow: 'auto',
                border: '1px solid',
                borderColor: 'divider',
            }}
        >
            {entries.map((entry) => (
                <ListItemButton key={entry.id} onClick={() => onSelect(entry)} disabled={disabled}>
                    <ListItemText primary={entry.name} />
                </ListItemButton>
            ))}
            {entries.length === 0 && emptyMessage !== undefined && (
                <ListItem>
                    <ListItemText primary={emptyMessage} />
                </ListItem>
            )}
        </List>
    );
}
