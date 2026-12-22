/** A three-page creator agreement with one empty text field, "advertiser", on page 2.
 * Page and field sizes are binary fractions of each other, so inspected widget rectangles compare exactly. */
export function formPdf() {
  const page = ({ contents, annots = '' }) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] '
    + '/Resources << /Font << /F1 3 0 R >> >> /Contents ' + contents + ' 0 R' + annots + ' >>';
  const text = ({ value }) => {
    const stream = 'BT /F1 12 Tf 50 300 Td (' + value + ') Tj ET\n';
    return '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream';
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R] /DR << /Font << /F1 3 0 R >> >> /DA (/F1 12 Tf 0 g) >> >>',
    '<< /Type /Pages /Kids [4 0 R 5 0 R 6 0 R] /Count 3 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    page({ contents: 7 }),
    page({ contents: 8, annots: ' /Annots [10 0 R]' }),
    page({ contents: 9 }),
    text({ value: 'Campaign brief' }),
    text({ value: 'Payment terms' }),
    text({ value: 'Appendix' }),
    '<< /Type /Annot /Subtype /Widget /FT /Tx /T (advertiser) /F 4 /Rect [50 100 250 150] /P 5 0 R /DA (/F1 12 Tf 0 g) >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    offsets.push(String(body.length).padStart(10, '0') + ' 00000 n \n');
    body += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const size = objects.length + 1;
  return Buffer.from(body + 'xref\n0 ' + size + '\n' + offsets.join('')
    + 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + body.length + '\n%%EOF\n');
}
