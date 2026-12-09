'use strict';

function safeNativeLog(write, text, onError) {
  try {
    write(text);
    return true;
  } catch (error) {
    try {
      onError?.(error);
    } catch {
      // Logging must never prevent the native command from being attempted.
    }
    return false;
  }
}

function createNativeRestorationSteps(input) {
  return [
    { id: 'restore-cf', description: 'Restore original current CF export', args: [...input.cfImportArgs] },
    { id: 'restore-cfe', description: 'Restore original current CFE export', args: [...input.cfeImportArgs] },
    { id: 'activate-cfe', description: 'Set restored CFE active', args: [...input.activateCfeArgs] },
    { id: 'check-cf', description: 'Check restored CF configuration', args: [...input.checkCfArgs] },
    { id: 'check-cfe', description: 'Check restored CFE configuration', args: [...input.checkCfeArgs] },
    { id: 'apply-cf', description: 'Apply restored CF configuration', args: [...input.applyCfArgs] },
    { id: 'apply-cfe', description: 'Apply restored CFE configuration', args: [...input.applyCfeArgs] },
    { id: 'reactivate-cfe', description: 'Reassert restored CFE active', args: [...input.activateCfeArgs] },
  ];
}

function runNativeRestorationSteps(options) {
  const outcomes = [];
  const commandFailures = [];
  const reportingErrors = [];
  const recordReportingError = (error, step, phase) => {
    reportingErrors.push({ id: step.id, phase, error });
    try {
      options.onReportError?.({ id: step.id, phase, error });
    } catch (recorderError) {
      reportingErrors.push({ id: step.id, phase: phase + '-recorder', error: recorderError });
    }
    try {
      options.safeStderr?.(error, step, phase);
    } catch (stderrError) {
      reportingErrors.push({ id: step.id, phase: phase + '-stderr', error: stderrError });
    }
  };
  const reportSafely = (callback, step, phase) => {
    try {
      callback?.(step, phase);
    } catch (error) {
      recordReportingError(error, step, phase);
    }
  };
  for (const step of options.steps) {
    reportSafely(options.onProgress, step, 'progress');
    reportSafely(options.writeReport, step, 'before-command');
    try {
      const result = options.executeCommand(step);
      outcomes.push({ id: step.id, succeeded: true, result });
    } catch (error) {
      commandFailures.push({ id: step.id, description: step.description, error });
      outcomes.push({ id: step.id, succeeded: false });
    }
    reportSafely(options.writeReport, step, 'after-command');
  }
  return { outcomes, commandFailures, reportingErrors };
}

module.exports = { createNativeRestorationSteps, runNativeRestorationSteps, safeNativeLog };
