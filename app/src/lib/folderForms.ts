import { strToU8, zipSync } from 'fflate'
import type { DocumentType, Origin, Requirement } from '../data/types'
import { downloadStoredFile } from './storedFiles'

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function paragraph(text: string, style = 'Normal') {
  const escaped = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t xml:space="preserve">${escaped}</w:t></w:r></w:p>`
}

export function isWordForm(nameOrUrl: string) {
  return /\.docx(?:$|[?#])/i.test(nameOrUrl)
}

export async function downloadFolderForm(type: DocumentType, unit: Origin, requirement?: Requirement) {
  if (requirement?.formUrl && isWordForm(requirement.formName ?? requirement.formUrl)) {
    return downloadStoredFile(requirement.formUrl, requirement.formName || `${requirement.label}.docx`)
  }
  if (!requirement && type.templateUrl && isWordForm(type.templateName ?? type.templateUrl)) {
    return downloadStoredFile(type.templateUrl, type.templateName)
  }
  const audience = type.audience === 'faculty' ? 'Faculty' : 'Student'
  const fields = [
    paragraph(`${unit}   /   ${audience} documents`, 'Unit'),
    paragraph(requirement?.label ?? type.name, 'Title'),
    paragraph(requirement ? `Complete this form for your ${type.name} request. Include any evidence requested by the college.` : 'Complete the requester details and describe the document you need. Include the required forms listed below.'),
    paragraph('Requester details', 'Heading1'),
    paragraph('Full name     _____________________________________________'),
    paragraph(`${audience} ID     _____________________________________________`),
    paragraph('Department or program     _________________________________'),
    paragraph('University email     _______________________________________'),
    paragraph('Date     ____________________'),
    paragraph(requirement ? 'Details for this form' : 'Purpose of request', 'Heading1'),
    paragraph(requirement?.why || '[Enter details here.]'),
  ]
  if (requirement?.source) fields.push(paragraph(`Source: ${requirement.source}`))
  if (!requirement && type.requirements.some((item) => item.required)) {
    fields.push(paragraph('Required forms', 'Heading1'))
    for (const item of type.requirements.filter((item) => item.required)) fields.push(paragraph(item.label))
  }
  const styles = [
    ['Normal', 'Normal', 22, '242534', false, 100],
    ['Unit', 'Unit', 20, '343779', true, 140],
    ['Title', 'Title', 38, '000000', true, 180],
    ['Heading1', 'Heading 1', 26, '242534', true, 120],
  ].map(([id, name, size, color, bold, after]) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:pPr><w:spacing w:before="${id === 'Heading1' ? 220 : 0}" w:after="${after}"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${bold ? '<w:b/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr></w:style>`).join('')
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'),
    '_rels/.rels': strToU8(`<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': strToU8(`<w:document xmlns:w="${word}"><w:body>${fields.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1200" w:right="1300" w:bottom="1200" w:left="1300"/></w:sectPr></w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(`<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${office}/styles" Target="styles.xml"/></Relationships>`),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${word}">${styles}</w:styles>`),
  })
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }))
  try {
    const filename = `${unit} ${audience} - ${requirement?.label ?? type.name}`.replace(/[<>:"/\\|?*]/g, '-').slice(0, 180)
    await downloadStoredFile(url, `${filename}.docx`)
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
