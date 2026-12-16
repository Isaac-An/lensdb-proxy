
export interface Lens {
  id: string;
  name: string;
  sensorSize: string | null;
  efl: string | null;
  maxImageCircle: string | null;
  fNo: string | null;
  fovD: string | null;
  fovH: string | null;
  fovV: string | null;
  ttl: string | null;
  tvDistortion: string | null;
  relativeIllumination: string | null;
  chiefRayAngle: string | null;
  mountType: string | null;
  lensStructure: string | null;
  price: string | null;
  pdfUrl: string | null;
  countryOfOrigin?: string | null;
  sourcePath?: string;
  extractionStatus?: 'extracted' | 'failed' | 'needs_review' | 'needs_split_review' | 'processing';
  /** Fields the extractor was under 85% sure of. Each needs a person's eye. */
  uncertainFields?: string[];
  /** True when the PDF had no text layer and the figures were read off the page. */
  readFromImage?: boolean;
  stagedLenses?: any[];
  debug_pdfText_sample?: string;
  debug_aiRaw?: string;
  debug_parseResult?: Record<string, any>;
  debug_error?: string;
  updatedAt?: any;
  createdAt?: any;
  missingFields?: string[];
}

export interface SupplierLens extends Lens {
  supplier: string;
  countryOfOrigin?: string | null;
}
