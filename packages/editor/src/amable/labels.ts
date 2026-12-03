/** UI strings of the editor; the app passes translations (keys under `editor.*` in @amable/i18n). */
export interface EditorLabels {
  readonly insert: string;
  readonly insertField: string;
  readonly button: string;
  readonly buttonLabel: string;
  readonly buttonLink: string;
  readonly align: string;
  readonly alignLeft: string;
  readonly alignCenter: string;
  readonly alignRight: string;
  readonly textColor: string;
  readonly divider: string;
  readonly spacer: string;
  readonly height: string;
  readonly columns2: string;
  readonly columns3: string;
  readonly header: string;
  readonly footer: string;
  readonly unsubscribeLabel: string;
  readonly unsubscribeNote: string;
  readonly preheader: string;
  readonly preheaderPlaceholder: string;
  readonly condition: string;
  readonly conditionIf: string;
  readonly conditionTag: string;
  readonly conditionField: string;
  readonly conditionExpression: string;
  readonly conditionHasTag: string;
  readonly conditionHasNotTag: string;
  readonly conditionOtherwise: string;
  readonly conditionAddOtherwise: string;
  readonly conditionRemoveOtherwise: string;
  readonly operators: Readonly<
    Record<
      | 'equals'
      | 'not_equals'
      | 'contains'
      | 'greater_than'
      | 'less_than'
      | 'is_blank'
      | 'is_present',
      string
    >
  >;
  readonly value: string;
  readonly rawLiquid: string;
  readonly rawLiquidHint: string;
  readonly fallback: string;
  readonly fallbackPlaceholder: string;
  readonly noFields: string;
  readonly imageLink: string;
  readonly image: string;
  readonly remove: string;
  readonly unsupported: string;
  readonly email: string;
  readonly emailStyleHint: string;
  readonly emailStyleReset: string;
  readonly settings: string;
  readonly section: string;
  readonly columns: string;
  readonly blockWidth: string;
  readonly widthFull: string;
  readonly widthContent: string;
  readonly background: string;
  readonly paddingTop: string;
  readonly paddingBottom: string;
  readonly paddingX: string;
  readonly padding: string;
  readonly radius: string;
  readonly columnWidths: string;
  readonly columnsEqual: string;
  readonly columnsFirst: string;
  readonly columnsMiddle: string;
  readonly columnsLast: string;
  readonly gap: string;
  readonly stack: string;
  readonly columnsBackground: string;
  readonly imageUrl: string;
  readonly imageChoose: string;
  readonly imageAlt: string;
  readonly imageLogo: string;
  readonly size: string;
  readonly sizeSmall: string;
  readonly sizeMedium: string;
  readonly sizeLarge: string;
  readonly fullWidth: string;
  readonly fontSize: string;
  readonly fontSizeDefault: string;
  readonly textBelow: string;
  readonly moveUp: string;
  readonly moveDown: string;
  readonly duplicate: string;
  readonly colorDefault: string;
  readonly colorPrimary: string;
  readonly colorSoft: string;
  readonly colorButton: string;
  readonly colorWhite: string;
  readonly colorDark: string;
  readonly colorCustom: string;
  readonly pageColor: string;
  readonly primaryColor: string;
  readonly softColor: string;
  readonly buttonColor: string;
  readonly buttonTextColor: string;
  readonly buttonRadius: string;
  readonly font: string;
  readonly fontBrand: string;
  readonly fontSystem: string;
  readonly rawEdit: string;
  readonly rawPreview: string;
}

export const DEFAULT_EDITOR_LABELS: EditorLabels = {
  insert: 'Insert',
  insertField: 'Insert field',
  button: 'Button',
  buttonLabel: 'Label',
  buttonLink: 'Link',
  align: 'Alignment',
  alignLeft: 'Left',
  alignCenter: 'Center',
  alignRight: 'Right',
  textColor: 'Text color',
  divider: 'Divider',
  spacer: 'Spacer',
  height: 'Height',
  columns2: 'Two columns',
  columns3: 'Three columns',
  header: 'Header',
  footer: 'Footer',
  unsubscribeLabel: 'Unsubscribe link text',
  unsubscribeNote: 'The unsubscribe link is always added and cannot be removed.',
  preheader: 'Preheader',
  preheaderPlaceholder: 'Preview text shown next to the subject in the inbox',
  condition: 'Condition',
  conditionIf: 'If',
  conditionTag: 'Tag',
  conditionField: 'Field',
  conditionExpression: 'Liquid expression',
  conditionHasTag: 'has tag',
  conditionHasNotTag: 'does not have tag',
  conditionOtherwise: 'Otherwise',
  conditionAddOtherwise: 'Add “otherwise”',
  conditionRemoveOtherwise: 'Remove “otherwise”',
  operators: {
    equals: 'is',
    not_equals: 'is not',
    contains: 'contains',
    greater_than: 'is greater than',
    less_than: 'is less than',
    is_blank: 'is empty',
    is_present: 'is not empty',
  },
  value: 'Value',
  rawLiquid: 'HTML / Liquid',
  rawLiquidHint: 'HTML and Liquid, rendered for each recipient.',
  fallback: 'Fallback',
  fallbackPlaceholder: 'Shown when the field is empty',
  noFields: 'No matching fields',
  imageLink: 'Image link',
  image: 'Image',
  remove: 'Remove',
  unsupported:
    'This content uses blocks this version cannot edit. It is unchanged: a newer version of the app is needed to edit it.',
  email: 'Email',
  emailStyleHint:
    'Uses the brand colors and font. Click a section, columns, an image or a button to change how it looks.',
  emailStyleReset: 'Use the brand style',
  settings: 'Settings',
  section: 'Section',
  columns: 'Columns',
  blockWidth: 'Width',
  widthFull: 'Full',
  widthContent: 'Contained',
  background: 'Background',
  paddingTop: 'Space above',
  paddingBottom: 'Space below',
  paddingX: 'Space on the sides',
  padding: 'Inner space',
  radius: 'Corners',
  columnWidths: 'Column widths',
  columnsEqual: 'Equal',
  columnsFirst: 'First wide',
  columnsMiddle: 'Middle wide',
  columnsLast: 'Last wide',
  gap: 'Space between columns',
  stack: 'On phones, put the columns one below the other',
  columnsBackground: 'Column background',
  imageUrl: 'Image address',
  imageChoose: 'Choose an image',
  imageAlt: 'Alternative text',
  imageLogo: 'Use the brand logo',
  size: 'Size',
  sizeSmall: 'Small',
  sizeMedium: 'Medium',
  sizeLarge: 'Large',
  fullWidth: 'As wide as the space available',
  fontSize: 'Text size',
  fontSizeDefault: 'Default',
  textBelow: 'Add text below',
  moveUp: 'Move up',
  moveDown: 'Move down',
  duplicate: 'Duplicate',
  colorDefault: 'Default',
  colorPrimary: 'Brand primary',
  colorSoft: 'Brand light',
  colorButton: 'Brand buttons',
  colorWhite: 'White',
  colorDark: 'Dark',
  colorCustom: 'Another color',
  pageColor: 'Page background',
  primaryColor: 'Primary',
  softColor: 'Light background',
  buttonColor: 'Buttons',
  buttonTextColor: 'Button text',
  buttonRadius: 'Button corners',
  font: 'Font',
  fontBrand: 'Brand font',
  fontSystem: 'System font',
  rawEdit: 'Edit code',
  rawPreview: 'Show preview',
};
