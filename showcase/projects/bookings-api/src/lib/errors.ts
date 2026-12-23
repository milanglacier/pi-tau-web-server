export class NotFoundError extends Error {
  statusCode = 404;
  constructor(kind: string, id: string) { super(`${kind} ${id} not found`); }
}

export class ClassFullError extends Error {
  statusCode = 409;
  code = 'class_full';
  constructor(classId: string) { super(`class ${classId} is full`); }
}
