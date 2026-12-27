import { fixture } from './harness-fixture.mjs'
import { createLab, createTopic } from '../server/lab/core.mjs'
export function setup(test, { count = 3, blind = false, provider = 'codex', model = 'gpt-6.3-astra' } = {}) {
  const f = fixture(provider, model, count)
  const members = f.people.map(x => x.id)
  const lab = createLab(f.s, { name: '合成实验室', members })
  const t = createTopic(f.s, {
    title: '对话压缩与记忆保真',
    goal: '同字符预算下如何保留更正信息、否定与出处？',
    members,
    lab: lab.id,
    blind,
  })
  test.after(() => f.cleanup())
  return { ...f, lab, t, members, a: members[0], b: members[1], c: members[2] }
}
// Tiny valid self-authored fixture. No corpus or fonts required on disk.
export function samplePDF(pages = ['Retention depends on correction.', 'Figure 1: 2 vs 4.']) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      pages.length +
      ' /Kids [' +
      pages.map((_, i) => 4 + i * 2 + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /Font /BaseFont /Helvetica /Subtype /Type1 >>',
  ]
  for (const body of pages) {
    const content = body ? 'BT /F1 20 Tf 16 300 Td (' + body + ') Tj ET' : '10 20 180 90 re f'
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (objects.length + 2) +
        ' 0 R >>',
      '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    )
  }
  let pdf = '%PDF-1.4\n'
  const indexes = objects.map((body, i) => {
    const offset = pdf.length
    pdf += i + 1 + ' 0 obj\n' + body + '\nendobj\n'
    return offset
  })
  const n = pdf.length
  pdf +=
    'xref\n0 ' +
    (objects.length + 1) +
    '\n0000000000 65535 f \n' +
    indexes.map(i => String(i).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' +
    (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' +
    n +
    '\n%%EOF\n'
  return Buffer.from(pdf)
}
