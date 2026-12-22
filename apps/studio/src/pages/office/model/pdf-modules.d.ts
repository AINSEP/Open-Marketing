declare module '@jini-ai/agent-plugins/office/pdf' {
    export const loadPdfPage: unknown;
}

declare module '@jini-ai/office/pdf/worker?worker' {
    const PdfWorker: new () => Worker;
    export default PdfWorker;
}
