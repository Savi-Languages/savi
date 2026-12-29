import { Message } from '@/lib';
import { v4 as uuidv4 } from 'uuid';

export interface ExtensionMessage {
    data: Message;
    tabId?: number;
    src?: string;
}

export const id = uuidv4();
