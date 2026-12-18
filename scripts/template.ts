// Сохраняет шаблон почерка в shablon-pocherku.pdf (для печати без сайта)
import fs from 'node:fs';
import { renderTemplatePdf } from '../src/handwriting/template';

renderTemplatePdf().then((pdf) => {
  fs.writeFileSync('shablon-pocherku.pdf', pdf);
  console.log('shablon-pocherku.pdf');
});
