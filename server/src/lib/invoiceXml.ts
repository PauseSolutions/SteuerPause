import { rateText } from './stbvvRate.js';
import { periodLabel } from './invoicePeriod.js';
import { invoiceTotals } from './invoiceCalc.js';
import { countryCode } from './invoiceSettings.js';
import type { InvoiceSettings } from './invoiceSettings.js';
import type { PdfInvoice } from './invoicePdf.js';

/** E-Rechnung nach EN 16931 im Format UN/CEFACT CII (D16B) – als ZUGFeRD/Factur-X (eingebettet im PDF) oder als XRechnung (reine XML-Datei) */
export type EInvoiceProfile = 'zugferd' | 'xrechnung';

const GUIDELINE: Record<EInvoiceProfile, string> = {
  zugferd: 'urn:cen.eu:en16931:2017',
  xrechnung: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const amt = (cents: number) => (cents / 100).toFixed(2);
const qty = (n: number) => String(Math.round(n * 10000) / 10000);
const d102 = (iso: string) => iso.replace(/-/g, '');
const dt = (iso: string) => `<udt:DateTimeString format="102">${d102(iso)}</udt:DateTimeString>`;

/** Einheit → UN/ECE-Recommendation-20-Code */
export function unitCode(unit: string): string {
  const u = unit.trim().toLowerCase().replace(/\.$/, '');
  if (/^(std|stunde|stunden|h)$/.test(u)) return 'HUR';
  if (/^(monat|monate|mon)$/.test(u)) return 'MON';
  if (/^(tag|tage|d)$/.test(u)) return 'DAY';
  if (/^(jahr|jahre)$/.test(u)) return 'ANN';
  if (/^km$/.test(u)) return 'KMT';
  if (/^(pauschale|psch|pausch)$/.test(u)) return 'LS';
  return 'C62'; // Stück / sonstige Einheit
}

export interface EInvoiceInput {
  settings: Pick<InvoiceSettings, 'company' | 'bank'>;
  invoice: PdfInvoice & { number: string };
  customerExtra: { email?: string; leitwegId?: string; vatId?: string };
}

/** Fehlende Angaben für die gewünschte Variante (leer = in Ordnung) */
export function einvoiceProblems(input: EInvoiceInput, profile: EInvoiceProfile): string[] {
  const out: string[] = [];
  const c = input.invoice.customer;
  if (!countryCode(c.country ?? 'Deutschland')) out.push('Land des Kunden');
  if (profile === 'xrechnung' && !input.customerExtra.email?.trim()) out.push('E-Mail-Adresse des Kunden (elektronische Adresse)');
  return out;
}

export function buildEInvoiceXml(input: EInvoiceInput, profile: EInvoiceProfile): string {
  const { settings, customerExtra } = input;
  // Stornorechnung = Gutschrift (TypeCode 381) mit positiven Beträgen; die Darstellung im PDF ist negativ
  const sv = input.invoice;
  const inv: typeof sv = sv.storno ? { ...sv, items: sv.items.map((i) => ({ ...i, quantity: Math.abs(i.quantity), netCents: Math.abs(i.netCents) })), totals: { ...sv.totals, discountAmountCents: Math.abs(sv.totals.discountAmountCents ?? 0) } } : sv;
  const co = settings.company, bank = settings.bank, cu = inv.customer;
  const small = inv.smallBusiness;
  const t = invoiceTotals(inv.items.map((i) => ({ quantity: i.quantity, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate })), small, { pct: inv.totals.discountPct ?? 0, cents: inv.totals.discountAmountCents ?? 0 });
  const exemptReason = small ? 'Kein Ausweis der Umsatzsteuer, da Kleinunternehmer gemäß § 19 UStG' : 'Umsatzsteuerfreie Leistung';
  const cat = (rate: number) => (rate > 0 ? 'S' : 'E');
  const sellerName = `${co.name}${co.legalForm ? ` ${co.legalForm}` : ''}`.trim();
  const buyerRef = customerExtra.leitwegId?.trim() || cu.number?.trim() || inv.reference.trim() || inv.number;
  const serviceFrom = inv.serviceFrom ?? inv.issueDate, serviceTo = inv.serviceTo ?? serviceFrom;
  const taxReg = (id: string, scheme: 'VA' | 'FC') => (id.trim() ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="${scheme}">${esc(id.trim())}</ram:ID></ram:SpecifiedTaxRegistration>` : '');

  const lines = inv.items.map((it, k) => {
    const gross = Math.round(it.quantity * it.unitPriceCents);
    const allowance = gross - it.netCents;
    const rate = small ? 0 : it.taxRate;
    const name = it.title.trim() || 'Leistung';
    const desc = [it.period ? periodLabel(it.period) : '', it.description.trim(), it.stbvv ? `${it.stbvv.paragraph ?? 'StBVV'} · Tabelle ${it.stbvv.table} · ${rateText(it.stbvv.tenth, it.stbvv.base)} · Gegenstandswert ${it.stbvv.value.toLocaleString('de-DE')} €` : ''].filter(Boolean).join('\n');
    return `<ram:IncludedSupplyChainTradeLineItem>
<ram:AssociatedDocumentLineDocument><ram:LineID>${k + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>
<ram:SpecifiedTradeProduct><ram:Name>${esc(name)}</ram:Name>${desc ? `<ram:Description>${esc(desc)}</ram:Description>` : ''}</ram:SpecifiedTradeProduct>
<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${(it.unitPriceCents / 100).toFixed(4)}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
<ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${unitCode(it.unit)}">${qty(it.quantity)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
<ram:SpecifiedLineTradeSettlement>
<ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${cat(rate)}</ram:CategoryCode><ram:RateApplicablePercent>${rate.toFixed(2)}</ram:RateApplicablePercent></ram:ApplicableTradeTax>
${allowance > 0 ? `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${amt(allowance)}</ram:ActualAmount><ram:Reason>Rabatt${it.discountPct ? ` ${it.discountPct} %` : ''}</ram:Reason></ram:SpecifiedTradeAllowanceCharge>` : ''}
<ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${amt(it.netCents)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
</ram:SpecifiedLineTradeSettlement>
</ram:IncludedSupplyChainTradeLineItem>`;
  }).join('\n');

  const taxes = t.breakdown.map((b) => `<ram:ApplicableTradeTax><ram:CalculatedAmount>${amt(b.taxCents)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>${b.rate > 0 ? '' : `<ram:ExemptionReason>${esc(exemptReason)}</ram:ExemptionReason>`}<ram:BasisAmount>${amt(b.netCents)}</ram:BasisAmount><ram:CategoryCode>${cat(b.rate)}</ram:CategoryCode><ram:RateApplicablePercent>${b.rate.toFixed(2)}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`).join('\n');

  const allowances = t.breakdown.filter((b) => (b.discountCents ?? 0) > 0).map((b) => `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${amt(b.discountCents!)}</ram:ActualAmount><ram:Reason>Gesamtrabatt${inv.totals.discountPct ? ` ${inv.totals.discountPct} %` : ''}</ram:Reason><ram:CategoryTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${cat(b.rate)}</ram:CategoryCode><ram:RateApplicablePercent>${b.rate.toFixed(2)}</ram:RateApplicablePercent></ram:CategoryTradeTax></ram:SpecifiedTradeAllowanceCharge>`).join('\n');

  const iban = bank.iban.replace(/\s+/g, '').toUpperCase();
  const buyerAddr = `<ram:PostalTradeAddress><ram:PostcodeCode>${esc(cu.zip ?? '')}</ram:PostcodeCode><ram:LineOne>${esc(cu.street ?? '')}</ram:LineOne><ram:CityName>${esc(cu.city ?? '')}</ram:CityName><ram:CountryID>${countryCode(cu.country ?? 'Deutschland') || 'DE'}</ram:CountryID></ram:PostalTradeAddress>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:xs="http://www.w3.org/2001/XMLSchema">
<rsm:ExchangedDocumentContext>${profile === 'xrechnung' ? '<ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter>' : ''}<ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${GUIDELINE[profile]}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>
<rsm:ExchangedDocument><ram:ID>${esc(inv.number)}</ram:ID><ram:TypeCode>${inv.storno ? 381 : 380}</ram:TypeCode><ram:IssueDateTime>${dt(inv.issueDate)}</ram:IssueDateTime></rsm:ExchangedDocument>
<rsm:SupplyChainTradeTransaction>
${lines}
<ram:ApplicableHeaderTradeAgreement>
<ram:BuyerReference>${esc(buyerRef)}</ram:BuyerReference>
<ram:SellerTradeParty>
<ram:Name>${esc(sellerName)}</ram:Name>
<ram:DefinedTradeContact><ram:PersonName>${esc(co.contactName)}</ram:PersonName><ram:TelephoneUniversalCommunication><ram:CompleteNumber>${esc(co.phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication><ram:EmailURIUniversalCommunication><ram:URIID>${esc(co.email)}</ram:URIID></ram:EmailURIUniversalCommunication></ram:DefinedTradeContact>
<ram:PostalTradeAddress><ram:PostcodeCode>${esc(co.zip)}</ram:PostcodeCode><ram:LineOne>${esc(co.street)}</ram:LineOne><ram:CityName>${esc(co.city)}</ram:CityName><ram:CountryID>${countryCode(co.country) || 'DE'}</ram:CountryID></ram:PostalTradeAddress>
<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(co.email)}</ram:URIID></ram:URIUniversalCommunication>
${taxReg(co.vatId, 'VA')}${co.vatId.trim() ? '' : taxReg(co.taxNumber, 'FC')}
</ram:SellerTradeParty>
<ram:BuyerTradeParty>
<ram:Name>${esc(cu.name)}</ram:Name>
${buyerAddr}
${customerExtra.email?.trim() ? `<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(customerExtra.email.trim())}</ram:URIID></ram:URIUniversalCommunication>` : ''}
${taxReg(customerExtra.vatId ?? '', 'VA')}
</ram:BuyerTradeParty>
</ram:ApplicableHeaderTradeAgreement>
<ram:ApplicableHeaderTradeDelivery><ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>${dt(serviceTo)}</ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent></ram:ApplicableHeaderTradeDelivery>
<ram:ApplicableHeaderTradeSettlement>
<ram:PaymentReference>${esc(inv.number)}</ram:PaymentReference>
<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${esc(iban)}</ram:IBANID><ram:AccountName>${esc(bank.holder.trim() || sellerName)}</ram:AccountName></ram:PayeePartyCreditorFinancialAccount>${bank.bic.trim() ? `<ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${esc(bank.bic.replace(/\s+/g, '').toUpperCase())}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>` : ''}</ram:SpecifiedTradeSettlementPaymentMeans>
${taxes}
<ram:BillingSpecifiedPeriod><ram:StartDateTime>${dt(serviceFrom)}</ram:StartDateTime><ram:EndDateTime>${dt(serviceTo)}</ram:EndDateTime></ram:BillingSpecifiedPeriod>
${allowances}
${inv.dueDate && !inv.storno ? `<ram:SpecifiedTradePaymentTerms><ram:Description>Zahlbar bis ${inv.dueDate.split('-').reverse().join('.')}</ram:Description><ram:DueDateDateTime>${dt(inv.dueDate)}</ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>` : ''}
<ram:SpecifiedTradeSettlementHeaderMonetarySummation>
<ram:LineTotalAmount>${amt(t.subtotalCents)}</ram:LineTotalAmount>
${t.discountAmountCents > 0 ? `<ram:AllowanceTotalAmount>${amt(t.discountAmountCents)}</ram:AllowanceTotalAmount>` : ''}
<ram:TaxBasisTotalAmount>${amt(t.netCents)}</ram:TaxBasisTotalAmount>
<ram:TaxTotalAmount currencyID="EUR">${amt(t.taxCents)}</ram:TaxTotalAmount>
<ram:GrandTotalAmount>${amt(t.grossCents)}</ram:GrandTotalAmount>
<ram:DuePayableAmount>${amt(t.grossCents)}</ram:DuePayableAmount>
</ram:SpecifiedTradeSettlementHeaderMonetarySummation>
${inv.storno ? `<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${esc(inv.storno.number)}</ram:IssuerAssignedID><ram:FormattedIssueDateTime><qdt:DateTimeString format="102">${d102(inv.storno.date)}</qdt:DateTimeString></ram:FormattedIssueDateTime></ram:InvoiceReferencedDocument>` : ''}
</ram:ApplicableHeaderTradeSettlement>
</rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>
`.replace(/\n\s*\n/g, '\n');
}
