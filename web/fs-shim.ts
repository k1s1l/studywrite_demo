// В браузере файлов шрифтов нет — берётся системный шрифт
export const existsSync = (_p: string) => false;
export default { existsSync };
