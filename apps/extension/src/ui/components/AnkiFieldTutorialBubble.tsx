import type { ReactElement } from 'react';
import Link from '@mui/material/Link';
import { Trans } from 'react-i18next';
import TutorialBubble from './TutorialBubble';

const copy = {
    deck: { introduction: 'ftue.deck', create: 'ftue.defaultDeck', fieldLabels: ['Deck'] },
    noteType: {
        introduction: 'ftue.noteType',
        create: 'ftue.defaultNoteType',
        fieldLabels: ['Note Type', 'Note Type'],
    },
};

export default function AnkiFieldTutorialBubble({
    field,
    noOptions,
    show,
    disabled,
    onCreateDefault,
    children,
}: {
    field: keyof typeof copy;
    noOptions: boolean;
    show: boolean;
    disabled: boolean;
    onCreateDefault: () => void;
    children: ReactElement;
}) {
    const { introduction, create, fieldLabels } = copy[field];
    return (
        <TutorialBubble
            show={show}
            placement="bottom"
            disabled={disabled}
            text={
                <>
                    <Trans
                        i18nKey={introduction}
                        components={fieldLabels.map((label, index) => (
                            <b key={index}>{label}</b>
                        ))}
                    />
                    {noOptions && (
                        <>
                            <p />
                            <Trans
                                i18nKey={create}
                                components={[
                                    <Link key={0} href="#" onClick={onCreateDefault}>
                                        create the default one
                                    </Link>,
                                ]}
                            />
                        </>
                    )}
                </>
            }
        >
            {children}
        </TutorialBubble>
    );
}
