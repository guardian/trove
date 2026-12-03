import { parameterNames } from 'shared/parameters';
import { getSsmParameter } from 'shared/ssm';
import type { Stage } from 'shared/stage';

/** For scripts: the stage's collection endpoint from SSM, or undefined for LOCAL docker-compose. */
export const openSearchEndpoint = (
	stage: Stage,
): Promise<string | undefined> =>
	stage === 'LOCAL'
		? Promise.resolve(undefined)
		: getSsmParameter(parameterNames(stage).openSearchEndpoint);
