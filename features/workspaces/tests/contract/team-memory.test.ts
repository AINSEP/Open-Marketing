import { createMemoryTeam } from "../../index.js";
import { teamPortSuite } from "./team-suite.js";

teamPortSuite({ create: createMemoryTeam });
