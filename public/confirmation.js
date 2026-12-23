// One field description drives both browser validation and the RPC response.
// Only the server's original request determines the allowed fields and options.
export const questionMethod = 'item/tool/requestUserInput';
export const elicitationMethod = 'mcpServer/elicitation/request';

function choices(schema) {
  if (schema.type === 'boolean') return [{ label:'是', value:true }, { label:'否', value:false }];
  const source = schema.items || schema;
  const items = source.anyOf || source.oneOf;
  if (items) return items.map(item => ({ label:item.title || item.const, value:item.const }));
  return source.enum?.map((value,i) => ({ label:source.enumNames?.[i] || value, value }));
}

export function questionFields(method, params) {
  if (method === questionMethod) {
    if (!params.questions?.length) throw new Error('问题列表为空');
    return params.questions.map(q => ({
      id:q.id, title:q.header || '问题', description:q.question, type:'string',
      required:true, custom:q.isOther, secret:q.isSecret,
      choices:q.options?.map(o=>({label:o.label, value:o.label, description:o.description})),
    }));
  }
  if (method !== elicitationMethod) return null;
  const schema = params.requestedSchema;
  if (params.mode !== 'form' || schema?.type !== 'object' || !schema.properties) {
    throw new Error('当前仅支持标准 MCP 表单');
  }
  return Object.entries(schema.properties).map(([id,field]) => {
    const options = choices(field);
    if (!['string','boolean','integer','number','array'].includes(field.type) ||
        (field.type === 'array' && !options?.length)) throw new Error('不支持的字段类型');
    return { id, type:field.type, title:field.title || id, description:field.description, format:field.format,
      minItems:field.minItems, maxItems:field.maxItems, minimum:field.minimum, maximum:field.maximum,
      minLength:field.minLength, maxLength:field.maxLength, required:schema.required?.includes(id) || false, choices:options };
  });
}

export function fieldError(field, value) {
  if (value === undefined || (field.type === 'string' && value === '') || (field.type === 'array' && Array.isArray(value) && !value.length)) {
    return field.required ? '请填写这一项' : '';
  }
  const allowed = v => field.choices?.some(o=>o.value===v);
  if (field.type === 'array') {
    if (!Array.isArray(value) || !value.every(allowed) || new Set(value).size !== value.length) return '请选择有效选项';
    if (value.length < field.minItems || value.length > field.maxItems) return '请检查选项数量';
    return '';
  }
  if (field.choices?.length && !field.custom && !allowed(value)) return '请选择一个选项';
  if (field.type === 'boolean') return typeof value === 'boolean' ? '' : '请明确选择是或否';
  if (field.type === 'number' || field.type === 'integer') {
    if (!Number.isFinite(value) || (field.type === 'integer' && !Number.isSafeInteger(value))) return '请填写有效数字';
    if (value < field.minimum || value > field.maximum) return '数字超出允许范围';
    return '';
  }
  if (typeof value !== 'string' || !value.trim()) return '请填写有效文本';
  if (value.length < field.minLength) return '请至少填写 ' + field.minLength + ' 个字符';
  if (value.length > (field.maxLength ?? 12000)) return '最多可填写 ' + (field.maxLength ?? 12000) + ' 个字符';
  if (field.format === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value)) return '请输入邮箱地址';
  if (field.format === 'uri' && !URL.canParse(value)) return '请输入完整地址';
  if ((field.format === 'date' || field.format === 'date-time') && !Number.isFinite(Date.parse(value))) return '请填写有效日期';
  return '';
}

export function questionResponse(method, params, decision, values) {
  const fields = questionFields(method,params);
  const native = method === questionMethod;
  if (decision === 'skip') return native ? { answers:{} } : { action:'decline',content:null,_meta:null };
  if (decision !== 'submit' || !Array.isArray(values) || values.length !== fields.length) throw new Error('无效的表单答复');
  const entries=[];
  fields.forEach((field,i)=>{
    const value = values[i] ?? undefined;
    const error = fieldError(field,value);
    if (error) throw new Error(field.title + ' · ' + error);
    if (value !== undefined && value !== '' && (!Array.isArray(value) || value.length)) {
      entries.push([field.id,native ? { answers:[value] } : value]);
    }
  });
  const result=Object.fromEntries(entries);
  return native ? { answers:result } : { action:'accept',content:result,_meta:null };
}
