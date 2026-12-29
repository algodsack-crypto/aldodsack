// Keep Windows RAW jobs short so the native ZD220 pacer can leave cooling time
// even when the spooler buffers a whole job. Validation still accepts 50 labels.
export const zebraJobSize = 5;
