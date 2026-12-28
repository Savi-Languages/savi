import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import DialogActions from '@mui/material/DialogActions';
import { useTranslation } from 'react-i18next';

interface Props {
    open: boolean;
    onRefresh: () => void;
    onClose: () => void;
}

const NeedRefreshDialog = ({ open, onRefresh, onClose }: Props) => {
    const { t } = useTranslation();
    return (
        <Dialog open={open} onClose={onClose}>
            <DialogTitle>{t('app.pwaUpdatePromptTitle')}</DialogTitle>
            <DialogContent>
                {t('app.pwaUpdatePromptBody')} After updating, choose Restore last session to resume local files. If
                permission expired, reselect the media and subtitles.
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Later</Button>
                <Button onClick={onRefresh}>{t('action.ok')}</Button>
            </DialogActions>
        </Dialog>
    );
};

export default NeedRefreshDialog;
