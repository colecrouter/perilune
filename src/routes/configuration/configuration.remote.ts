import { command, query } from '$app/server';
import { Schema } from 'effect';
import { remoteRecord } from '#lib/server/remote-input.js';
import { Owner } from '#lib/server/scopes.js';
import * as files from '#lib/server/configuration-operations.js';
import * as application from '#lib/server/configuration-application-operations.js';

const parameters = Schema.toStandardSchemaV1(Schema.Record(Schema.String, Schema.String));
const body = remoteRecord(2097152);
export const readConfiguration = query(parameters, Owner.handler(files.read));
export const getConfigurationDocument = query(
	Schema.toStandardSchemaV1(Schema.String),
	Owner.handler(files.document)
);
export const saveConfiguration = command(body, Owner.handler(files.write));
export const getConfigurationRecovery = query(Owner.handler(application.status));
export const reviewPendingConfiguration = query(Owner.handler(application.review));
export const applyConfiguration = command(body, Owner.handler(application.write));
export const acceptExternalConfiguration = command(
	Schema.toStandardSchemaV1(
		Schema.Struct({
			id: Schema.String,
			expectedVersion: Schema.String,
			confirmedReview: Schema.Literal(true)
		})
	),
	Owner.handler(application.acceptExternal)
);
export const getConfigurationSnapshot = query(parameters, Owner.handler(application.snapshot));
