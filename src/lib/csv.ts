const dangerousFormula=/^[=+\-@\t\r]/;

function cell(value:unknown) {
  let text=value == null ? '' : String(value);
  if(dangerousFormula.test(text)) text=`'${text}`;
  return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"','""')}"` : text;
}

export function toCsv(columns:string[],rows:Record<string,unknown>[]) {
  const lines=[columns.map(cell).join(';'),...rows.map(row=>columns.map(column=>cell(row[column])).join(';'))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function downloadCsv(filename:string,columns:string[],rows:Record<string,unknown>[]) {
  const blob=new Blob([toCsv(columns,rows)],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob); const anchor=document.createElement('a');
  anchor.href=url; anchor.download=filename; anchor.click(); URL.revokeObjectURL(url);
}

function normalizedHeader(value:string) {
  return value.replace(/^\uFEFF/,'').trim().toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g,'');
}

export function parseCsv(input:string):Record<string,string>[] {
  const delimiter=(input.split(/\r?\n/,1)[0].match(/;/g)?.length??0)>=(input.split(/\r?\n/,1)[0].match(/,/g)?.length??0)?';':',';
  const rows:string[][]=[];let row:string[]=[];let value='';let quoted=false;
  for(let index=0;index<input.length;index++) {
    const char=input[index];
    if(quoted) {
      if(char==='"'&&input[index+1]==='"'){value+='"';index++;}
      else if(char==='"')quoted=false; else value+=char;
    } else if(char==='"'&&value==='') quoted=true;
    else if(char===delimiter){row.push(value);value='';}
    else if(char==='\n'){row.push(value.replace(/\r$/,''));rows.push(row);row=[];value='';}
    else value+=char;
  }
  if(quoted) throw new Error('Unclosed quote');
  if(value||row.length){row.push(value.replace(/\r$/,''));rows.push(row);}
  const headers=(rows.shift()??[]).map(normalizedHeader);
  if(!headers.length||headers.some(header=>!header)||new Set(headers).size!==headers.length) throw new Error('Invalid headers');
  const records=rows.filter(cells=>cells.some(item=>item.trim()));
  if(records.some(cells=>cells.length!==headers.length)) throw new Error('Invalid column count');
  return records.map(cells=>Object.fromEntries(headers.map((header,index)=>[header,cells[index].trim()])));
}
