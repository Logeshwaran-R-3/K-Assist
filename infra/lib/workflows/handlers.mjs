// Step Functions state handlers (T-AWS-11 scaffolds). Each handler logs
// its transition and returns the input merged with its marker fields —
// real Aurora writes land with the domain Lambdas (T-070/T-110). Aurora
// remains the system of record; SFN executions only orchestrate (§29).

function trace(name, extra = {}) {
  return async (event = {}) => {
    console.log(JSON.stringify({ type: 'sfn_state', state: name, keys: Object.keys(event) }));
    return { ...event, [`${name}Done`]: true, ...extra };
  };
}

// Route mirroring infra/lib/ai/textract.mjs classifyDocument (kept in sync
// by synth tests on the workflow shape; logic unit-tested in ai-logic).
export function routeDocument(hints = {}) {
  if (hints.humanRequired) return 'HUMAN';
  const lang = String(hints.languageCode ?? '');
  const script = String(hints.script ?? '').toLowerCase();
  if (lang === 'ta-IN' || script.includes('tamil') || hints.handwritten === true || hints.printed === false) {
    return hints.altOcrAvailable ? 'ALT_OCR' : 'HUMAN';
  }
  return 'TEXTRACT';
}

export const classify = async (event = {}) => {
  const route = routeDocument(event.hints ?? {});
  console.log(JSON.stringify({ type: 'sfn_state', state: 'Classify', route }));
  return { ...event, route };
};

export const extractTextract = trace('ExtractTextract', { lines: [] });
export const extractAlt = trace('ExtractAlt', { lines: [] });
export const humanFallback = trace('HumanFallback', { lines: [] });
export const normalise = trace('NormaliseLines');
export const persist = trace('PersistReviewBatch');
export const markFailed = trace('MarkBatchFailed');
export const dispatchRecorded = trace('DispatchRecorded');
export const awaitReceipt = trace('AwaitReceipt', { outstanding: 0 });
export const reconcile = trace('Reconcile');
export const notifyRetailer = trace('NotifyRetailer');

// Callback-wait stub: with CALLBACK integration the execution pauses here
// until SendTaskSuccess/Failure supplies {outcome, outstanding}. In local
// skeleton invocation it echoes a terminal outcome so chains can be tested.
export const awaitAcceptance = trace('AwaitAcceptance', { outcome: 'ACCEPTED' });
