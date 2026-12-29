import type { ReactElement, ReactNode } from 'react';
import { humanReadableTime } from '@/lib/util';
import Tooltip from './Tooltip';

type Props = { children: ReactElement; open: boolean; value: ReactNode };

export const timestampSliderLabel = (milliseconds: number) => humanReadableTime(milliseconds, true);

export const timestampSliderTooltip = (placement: 'top' | 'bottom') =>
    function TimestampSliderTooltip({ children, open, value }: Props) {
        return (
            <Tooltip open={open} enterTouchDelay={0} placement={placement} title={value}>
                {children}
            </Tooltip>
        );
    };
