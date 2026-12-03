import Resolver from '@forge/resolver';
import { createBitbucketSource } from './server/bitbucket.ts';
import { prepareRepair } from './server/prepare.ts';
import { scanRelease } from './server/snapshot.ts';

const resolver = new Resolver();
resolver.define('scan', ({ context, payload }) => scanRelease(createBitbucketSource(context), payload?.showValues === true));
resolver.define('prepareRepair', ({ context, payload }) => prepareRepair(createBitbucketSource(context), payload));

export const handler = resolver.getDefinitions();
