import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import attempt_schema from "../schema/attempt.schema.json" with { type: "json" };
import strategy_schema from "../schema/strategy.schema.json" with { type: "json" };

const validator = new Ajv2020({ allErrors: false, strict: true, strictTypes: false });
validator.addSchema([strategy_schema, attempt_schema]);

function require_schema(reference: string): ValidateFunction {
    const validate = validator.getSchema(reference);
    if (!validate) throw new Error(`FAIL schema ${reference} is not registered`);
    return validate;
}

function make_schema_check(reference: string): (value: unknown) => string[] {
    const validate = require_schema(reference);
    return (value) => validate(value)
        ? []
        : (validate.errors ?? []).map((error) => `schema: ${error.instancePath || "/"} ${error.message}`);
}

export const check_strategy_schema = make_schema_check(strategy_schema.$id);
export const check_attempt_start_schema = make_schema_check(`${attempt_schema.$id}#/$defs/start`);
export const check_attempt_completion_schema = make_schema_check(`${attempt_schema.$id}#/$defs/completion`);
export { attempt_schema, strategy_schema };
