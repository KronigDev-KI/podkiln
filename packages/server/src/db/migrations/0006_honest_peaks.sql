-- Up to 0.5.0 a pod could be charged with memory of a neighbour that had just stopped. Such a value never went away by itself.
-- What lies above the estimate is forgotten once and measured again the next time the pod works alone.
UPDATE "pods" SET "measured_peak_mb" = NULL WHERE "measured_peak_mb" > "estimate_mb";
