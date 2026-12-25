/** [code] with each counted text it asks for (`tCount('name', …)`) as the two messages it has: `name_one` and `name_other`. */
export const withCountForms = (code: string): string =>
  code.replace(/\btCount\(\s*'(\w+)'/g, "t('$1_one'), t('$1_other'")
