import { test } from 'node:test';
import { strictEqual } from 'node:assert';
import { invoiceDocumentPath } from './documents.ts';

test('aceita caminhos oficiais do XML e DANFE', () => {
  const invoice = { id: 123, site_id: 'mlb', attributes: {
    xml_location: '/users/456/invoices/documents/xml/123/authorized',
    danfe_location: '/users/456/invoices/sites/MLB/documents/danfe/123',
  } };
  strictEqual(invoiceDocumentPath(invoice, '456', 'xml'), invoice.attributes.xml_location);
  strictEqual(invoiceDocumentPath(invoice, '456', 'danfe'), invoice.attributes.danfe_location);
});

test('usa caminhos canônicos quando a resposta só traz caminhos curtos', () => {
  const invoice = { id: 123, site_id: 'mlb', attributes: { xml_location: '/xml/1', danfe_location: '/danfe/2' } };
  strictEqual(invoiceDocumentPath(invoice, '456', 'xml'), '/users/456/invoices/documents/xml/123/authorized');
  strictEqual(invoiceDocumentPath(invoice, '456', 'danfe'), '/users/456/invoices/sites/MLB/documents/danfe/123');
});

test('não segue URL externa nem caminho de outro vendedor', () => {
  strictEqual(invoiceDocumentPath({ attributes: { xml_location: 'https://evil.example/xml' } }, '456', 'xml'), null);
  strictEqual(invoiceDocumentPath({ attributes: { xml_location: '/users/789/invoices/documents/xml/1/authorized' } }, '456', 'xml'), null);
});
