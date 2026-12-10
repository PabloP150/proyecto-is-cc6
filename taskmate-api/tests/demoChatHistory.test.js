const { demoChatHistory } = require('../services/demoChatHistory');

const FITFLOW = '5f23bc57-a64a-40ff-9d6e-3d7e83e68dd4';

describe('demoChatHistory (demo only)', () => {
    afterEach(() => { delete process.env.DEMO_CHAT_GROUP_ID; });

    it('scripts the FitFlow Demo chat, ending with the created project', () => {
        const messages = demoChatHistory(FITFLOW);
        expect(messages[0]).toMatchObject({ type: 'user' });
        expect(messages.at(-1)).toMatchObject({ type: 'system', event: 'project_created', groupName: 'FitFlow Demo' });
        expect(messages.every((m) => m.timestamp instanceof Date && m.content)).toBe(true);
    });

    it('leaves every other chat empty and can be turned off', () => {
        expect(demoChatHistory('')).toEqual([]);
        expect(demoChatHistory('11111111-1111-1111-1111-111111111111')).toEqual([]);
        process.env.DEMO_CHAT_GROUP_ID = 'off';
        expect(demoChatHistory(FITFLOW)).toEqual([]);
    });

    it('gives a fresh copy each time', () => {
        demoChatHistory(FITFLOW).push({ type: 'user', content: 'extra' });
        expect(demoChatHistory(FITFLOW).at(-1).type).toBe('system');
    });
});
