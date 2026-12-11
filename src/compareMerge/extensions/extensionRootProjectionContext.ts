import { projectExtensionRootPurpose } from './extensionRootPurpose';
import { projectExtensionRootProperties } from './extensionRootPropertiesProjection';
import type { ExtensionSemanticProjectionInput } from './extensionSemanticProjection';

export async function projectExtensionRootContexts(input: ExtensionSemanticProjectionInput) {
  const rootPurpose = await projectExtensionRootPurpose({
    target: input.target,
    incoming: input.incoming,
    session: input.session,
    globalBlockReason: input.globalBlockReason,
    cancellation: input.cancellation,
  });
  const rootProperties = await projectExtensionRootProperties({
    target: input.target,
    incoming: input.incoming,
    targetBase: input.targetBase,
    rows: input.rows,
    session: input.session,
    globalBlockReason: input.globalBlockReason,
  });
  return { rootPurpose, rootProperties };
}
