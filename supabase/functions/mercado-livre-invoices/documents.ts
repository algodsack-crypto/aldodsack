type InvoiceDocument = { id?: number | string; site_id?: string;
  attributes?: { xml_location?: string; danfe_location?: string } };

export function invoiceDocumentPath(invoice: InvoiceDocument, seller: string, kind: 'xml' | 'danfe') {
  const location = kind === 'xml' ? invoice.attributes?.xml_location : invoice.attributes?.danfe_location;
  const prefix = `/users/${seller}/invoices/`;
  if (location?.startsWith(prefix) && /^\/[a-zA-Z0-9/_-]+$/.test(location) && !location.includes('..')) return location;
  const id = String(invoice.id ?? '');
  if (!/^[1-9]\d*$/.test(id)) return null;
  if (kind === 'xml') return `${prefix}documents/xml/${id}/authorized`;
  const site = invoice.site_id?.toUpperCase();
  return site === 'MLB' ? `${prefix}sites/MLB/documents/danfe/${id}` : null;
}
