import TutorialBubble from './TutorialBubble';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import { useState } from 'react';
import { Trans } from 'react-i18next';
import { boldTranslationComponents } from './boldTranslationComponents';

const AnkiDialogTutorialBubble: React.FC<{
    disabled: boolean;
    show: boolean;
    children: React.ReactElement;
    onConfirm: () => void;
}> = ({ disabled, show, children, onConfirm }) => {
    const [showAnkiExplanation, setShowAnkiExplanation] = useState<boolean>();
    return (
        <TutorialBubble
            placement="bottom"
            disabled={disabled}
            disableArrow
            text={
                showAnkiExplanation ? (
                    <Trans
                        i18nKey="ftue.anki"
                        components={[
                            <Link key={0} href="https://apps.ankiweb.net/" target="_blank">
                                Anki
                            </Link>,
                            <b key={1}>SRS</b>,
                        ]}
                    />
                ) : (
                    <>
                        <Trans
                            i18nKey="ftue.ankiDialog"
                            components={boldTranslationComponents(['Anki Export Dialog', 'sentence', 'image', 'audio'])}
                        />
                        <p />
                        <Button onClick={() => setShowAnkiExplanation(true)} variant="contained" fullWidth>
                            <Trans i18nKey="ftue.whatsAnki" />
                        </Button>
                    </>
                )
            }
            onConfirm={onConfirm}
            show={show}
        >
            {children}
        </TutorialBubble>
    );
};

export default AnkiDialogTutorialBubble;
