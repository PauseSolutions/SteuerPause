import { createHash } from 'node:crypto';
import { plainAddPlaceholder } from '@signpdf/placeholder-plain';
import { P12Signer } from '@signpdf/signer-p12';
import { SignPdf } from '@signpdf/signpdf';
import forge from 'node-forge';
import { HttpError } from './http.js';

export interface CertInfo { subject: string; issuer: string; fingerprint: string; validFrom: Date; validTo: Date; selfSigned: boolean }

type Attr = { shortName?: string; name?: string; value?: unknown };
const rdn = (attrs: Attr[]) => attrs.map((a) => `${a.shortName ?? a.name}=${a.value}`).join(', ');
const cn = (attrs: Attr[]) => String(attrs.find((a) => a.shortName === 'CN')?.value ?? rdn(attrs));

/** Zertifikat (erstes mit privatem Schlüssel) aus einer PKCS#12-Datei lesen und prüfen */
export function readP12(p12: Buffer, password: string): CertInfo {
  let cert: forge.pki.Certificate | undefined;
  try {
    const asn = forge.asn1.fromDer(p12.toString('binary'));
    const p = forge.pkcs12.pkcs12FromAsn1(asn, false, password);
    const keyOid = forge.pki.oids.pkcs8ShroudedKeyBag as string, plainKeyOid = forge.pki.oids.keyBag as string, certOid = forge.pki.oids.certBag as string;
    const keyBags = p.getBags({ bagType: keyOid })[keyOid] ?? [];
    const keyBags2 = p.getBags({ bagType: plainKeyOid })[plainKeyOid] ?? [];
    if (!keyBags.length && !keyBags2.length) throw new Error('kein privater Schlüssel');
    cert = (p.getBags({ bagType: certOid })[certOid] ?? []).map((b) => b.cert).find(Boolean);
  } catch (e) {
    if (process.env.DEBUG_P12) console.error(e);
    throw new HttpError(400, `Das Zertifikat konnte nicht gelesen werden: ${(e as Error).message.includes('Invalid password') || /MAC/i.test((e as Error).message) ? 'Passwort falsch.' : 'keine gültige PKCS#12-Datei (.p12/.pfx) mit privatem Schlüssel.'}`, 'validation');
  }
  if (!cert) throw new HttpError(400, 'In der Datei steckt kein Zertifikat.', 'validation');
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  return {
    subject: cn(cert.subject.attributes), issuer: cn(cert.issuer.attributes), fingerprint: createHash('sha256').update(Buffer.from(der, 'binary')).digest('hex'),
    validFrom: cert.validity.notBefore, validTo: cert.validity.notAfter, selfSigned: rdn(cert.subject.attributes) === rdn(cert.issuer.attributes),
  };
}

/** Selbstsigniertes Zertifikat (RSA 2048, 10 Jahre) als PKCS#12 – schützt vor Veränderung, ist aber keiner Zertifizierungsstelle bekannt */
const ascii = (t: string) => t.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss').replace(/[^\x20-\x7e]/g, '').trim() || 'Steuer-Pause';
export function generateSelfSigned(organisation: string, password: string): { p12: Buffer; password: string; info: CertInfo } {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(10));
  cert.validity.notBefore = new Date(Date.now() - 3600_000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 86_400_000);
  const org = ascii(organisation);
  const attrs = [{ name: 'commonName', value: `${org} Rechnungssiegel` }, { name: 'organizationName', value: org }, { name: 'countryName', value: 'DE' }];
  cert.setSubject(attrs); cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true },
    { name: 'extKeyUsage', emailProtection: true },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = Buffer.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des', generateLocalKeyId: true })).getBytes(), 'binary');
  return { p12, password, info: readP12(p12, password) };
}

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** PDF mit einer unsichtbaren PAdES-ähnlichen Signatur (PKCS#7, SHA-256) versehen: jede spätere Änderung macht sie ungültig */
export async function signPdf(pdf: Buffer, p12: Buffer, password: string, reason: string, name: string): Promise<Buffer> {
  const withPlaceholder = plainAddPlaceholder({ pdfBuffer: pdf, reason, contactInfo: '', name, location: '', signatureLength: 16_000 });
  // PDF/A verlangt die Dokument-ID auch im Trailer des Signatur-Updates (die Bibliothek lässt sie weg)
  const origId = /\/ID\s*\[[^\]]*\]/.exec(pdf.subarray(Math.max(0, pdf.length - 600)).toString('latin1'))?.[0];
  let prepared = withPlaceholder;
  const tail = withPlaceholder.toString('latin1');
  const t = tail.lastIndexOf('trailer');
  if (origId && t > 0 && !tail.slice(t).includes('/ID')) {
    const close = tail.indexOf('>>', t);
    prepared = Buffer.concat([withPlaceholder.subarray(0, close), Buffer.from(`${origId}\n`, 'latin1'), withPlaceholder.subarray(close)]);
  }
  return new SignPdf().sign(prepared, new P12Signer(p12, { passphrase: password }));
}

/** Prüft die eingebettete Signatur: Sind die signierten Bytes noch unverändert? (Integrität; Vertrauen in den Aussteller prüft Adobe & Co.) */
export function verifySignature(pdf: Buffer): { signed: boolean; intact: boolean; signer?: string; signedAt?: Date; coversWholeFile: boolean } {
  const s = pdf.toString('latin1');
  const br = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(s);
  if (!br) return { signed: false, intact: false, coversWholeFile: false };
  const [a, b, c, d] = [Number(br[1]), Number(br[2]), Number(br[3]), Number(br[4])] as [number, number, number, number];
  const coversWholeFile = a === 0 && c + d === pdf.length;
  const hexStart = pdf.indexOf('<', a + b), hexEnd = pdf.indexOf('>', hexStart);
  try {
    const sig = Buffer.from(pdf.subarray(hexStart + 1, hexEnd).toString('latin1').replace(/[^0-9a-f]/gi, ''), 'hex');
    const asn = forge.asn1.fromDer(sig.toString('binary'), { strict: false, parseAllBytes: false } as unknown as boolean);
    const msg = forge.pkcs7.messageFromAsn1(asn) as forge.pkcs7.PkcsSignedData & { rawCapture: { digest?: string; authenticatedAttributes?: forge.asn1.Asn1[]; signature?: string; signerInfos?: unknown }; certificates: forge.pki.Certificate[] };
    const signed = Buffer.concat([pdf.subarray(a, a + b), pdf.subarray(c, c + d)]);
    const digest = createHash('sha256').update(signed).digest();
    // messageDigest-Attribut aus den signierten Attributen
    const attrs = msg.rawCapture.authenticatedAttributes ?? [];
    let attrDigest: Buffer | undefined;
    for (const at of attrs) {
      const oid = forge.asn1.derToOid((at.value as forge.asn1.Asn1[])[0]!.value as string);
      if (oid === forge.pki.oids.messageDigest) attrDigest = Buffer.from(((at.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!.value as string, 'binary');
    }
    if (process.env.DEBUG_P12) console.error('digest', digest.toString('hex'), attrDigest?.toString('hex'), attrs.length);
    let intact = !!attrDigest && attrDigest.equals(digest);
    // Signatur über die signierten Attribute mit dem Zertifikat prüfen
    const cert = msg.certificates[0];
    if (intact && cert && msg.rawCapture.signature) {
      const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
      const md = forge.md.sha256.create(); md.update(forge.asn1.toDer(set).getBytes());
      intact = (cert.publicKey as forge.pki.rsa.PublicKey).verify(md.digest().getBytes(), msg.rawCapture.signature);
    }
    const when = /\/M\s*\(D:(\d{14})/.exec(s);
    return { signed: true, intact: intact && coversWholeFile, signer: cert ? cn(cert.subject.attributes) : undefined, signedAt: when ? new Date(`${when[1]!.slice(0, 4)}-${when[1]!.slice(4, 6)}-${when[1]!.slice(6, 8)}T${when[1]!.slice(8, 10)}:${when[1]!.slice(10, 12)}:${when[1]!.slice(12, 14)}Z`) : undefined, coversWholeFile };
  } catch (e) { if (process.env.DEBUG_P12) console.error(e); return { signed: true, intact: false, coversWholeFile }; }
}
