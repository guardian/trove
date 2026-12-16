import { parameterNames } from 'shared/parameters';
import { getSsmParameter } from 'shared/ssm';
import type { Stage } from 'shared/stage';

/** docker-compose OpenSearch, as reached from this machine. */
export const localOpenSearchEndpoint = 'http://localhost:9200';

/** For scripts: the stage's collection endpoint from SSM, or docker-compose for LOCAL. */
export const openSearchEndpoint = (stage: Stage): Promise<string> =>
	stage === 'LOCAL'
		? Promise.resolve(localOpenSearchEndpoint)
		: getSsmParameter(parameterNames(stage).openSearchEndpoint);
