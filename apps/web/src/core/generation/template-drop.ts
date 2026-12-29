// Drag only a local identifier. Files, credentials and prompts stay out of DataTransfer.
export const TEMPLATE_TYPE = 'application/x-frameout-workflow';
export type TemplateOrigin = { x: number; y: number };
export type TemplateDrop = (id: string, point: TemplateOrigin) => void;
