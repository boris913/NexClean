// Contacts personnels : retrait d'un numéro dans les webhooks bruts (specs/COM2-01 RG-11).
import { describe, expect, it } from 'vitest';
import { lireWebhook, numerosDuWebhook, sansNumeros, variantesNumero } from '@/lib/whatsapp/evenements';

const changement = (field: string, value: object) => ({ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'PNID' }, ...value } });
const webhook = (...changes: object[]) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes }] });
const texte = (from: string, id: string) => ({ from, id, timestamp: '1762851600', type: 'text', text: { body: `message de ${from}` } });
const PERSO = new Set(variantesNumero('+237690000001'));

describe('variantes d’un numéro', () => {
  it('E.164 et ancienne forme camerounaise à 8 chiffres, dans les deux sens', () => {
    expect(variantesNumero('+237690000001')).toEqual(['237690000001', '23790000001']);
    expect(variantesNumero('+23790000001')).toEqual(['23790000001', '237690000001']);
    expect(variantesNumero('+33612345678')).toEqual(['33612345678']);
  });
});

describe('retrait d’un contact personnel dans un webhook (RG-11)', () => {
  it('message mêlé à celui d’un client : seul celui du client reste', () => {
    const corps = webhook(changement('messages', { contacts: [{ wa_id: '237690000001', profile: { name: 'Proche' } }, { wa_id: '237690000002', profile: { name: 'Client' } }], messages: [texte('237690000001', 'wamid.P'), texte('237690000002', 'wamid.C')] }));
    expect(numerosDuWebhook(corps)).toEqual(new Set(['237690000001', '237690000002']));
    const reste = sansNumeros(corps, PERSO);
    expect(JSON.stringify(reste)).not.toContain('237690000001');
    expect(JSON.stringify(reste)).not.toContain('Proche');
    expect(lireWebhook(reste).map((e) => e.waId)).toEqual(['wamid.C']);
  });

  it('webhook ne concernant que le contact : rien n’est conservé (message, écho, statut, ancienne forme)', () => {
    expect(sansNumeros(webhook(changement('messages', { contacts: [{ wa_id: '237690000001' }], messages: [texte('237690000001', 'wamid.P')] })), PERSO)).toBeNull();
    expect(sansNumeros(webhook(changement('messages', { messages: [texte('23790000001', 'wamid.A')] })), PERSO)).toBeNull();
    expect(sansNumeros(webhook(changement('smb_message_echoes', { message_echoes: [{ from: '237696370479', to: '237690000001', id: 'wamid.E', timestamp: '1', type: 'text', text: { body: 'Bonsoir' } }] })), PERSO)).toBeNull();
    expect(sansNumeros(webhook(changement('messages', { statuses: [{ id: 'wamid.S', status: 'read', timestamp: '1', recipient_id: '237690000001' }] })), PERSO)).toBeNull();
  });

  it('contacts synchronisés et historique : seules ses entrées sont retirées', () => {
    const corps = webhook(
      changement('smb_app_state_sync', { state_sync: [{ type: 'contact', contact: { full_name: 'Proche', phone_number: '237690000001' } }, { type: 'contact', contact: { full_name: 'Client', phone_number: '237690000002' } }] }),
      changement('history', { history: [{ metadata: {}, threads: [{ id: '237690000001', messages: [] }, { id: '237690000002', messages: [] }] }] }),
    );
    const reste = sansNumeros(corps, PERSO);
    expect(JSON.stringify(reste)).not.toContain('237690000001');
    expect(JSON.stringify(reste)).toContain('237690000002');
  });

  it('changement sans correspondant (compte, modèles) : conservé tel quel', () => {
    const corps = webhook(changement('account_update', { event: 'PARTNER_ADDED' }));
    expect(sansNumeros(corps, PERSO)).toEqual(corps);
  });
});
