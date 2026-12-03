import Resolver from '@forge/resolver';
import { createBitbucketSource } from './server/bitbucket';
import { prepareRepair } from './server/prepare';
import { scanRelease } from './server/snapshot';

const resolver = new Resolver();
resolver.define('scan', ({ context, payload }) => scanRelease(createBitbucketSource(context), payload?.showValues === true));
resolver.define('prepareRepair', ({ context, payload }) => prepareRepair(createBitbucketSource(context), payload));

export const handler = resolver.getDefinitions();
