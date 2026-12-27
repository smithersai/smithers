export function checkRetention(reference?: string): Promise<number>
export function checkFields(): Promise<number>
export function checkEpochs(reference?: string): Promise<number>
export function checkJson(): number
export function checkPerformance(): Promise<{ elapsedMs: number; originalBytes: number; retainedEvents: number }>
export function checkGenerationTraces(reference?: string): Promise<number>
