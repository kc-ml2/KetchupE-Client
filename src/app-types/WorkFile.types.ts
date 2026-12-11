/** An opaque reference to an XLSX picked in the native dialog; valid only for this app process. */
export type WorkFile = { id: string; name: string };

export interface WorkFileAPI {
  pickWorkFiles(multiple: boolean): Promise<WorkFile[]>;
}
