export function planTypeError(type) {
  if (/[,"]/.test(type)) return '쉼표와 큰따옴표 없이 성격 라벨 하나만 지정한다';
  if (/^(?:status|version):/i.test(type)) return '성격 라벨 형식 오류';
  return null;
}
