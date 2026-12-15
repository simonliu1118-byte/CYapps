import {renderWrangler} from './render-wrangler.mjs';
import {VALID} from '../tests/support/ci-config.js';
renderWrangler({env:VALID,outputPath:'wrangler.ci.generated.jsonc'});
