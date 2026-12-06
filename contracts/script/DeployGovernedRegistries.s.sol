// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {SeedList} from "../src/SeedList.sol";
import {Feedback} from "../src/Feedback.sol";

/// @notice Deploys SeedList and Feedback, both governed by the Bloxchain account (TRD 3.6, 6.4, 9.2–9.3).
/// Env: GOVERNANCE_ACCOUNT, ESCROW (the Escrow whose jobIds Feedback records). Signer comes from the CLI (--account / --private-key flag), never from a file.
/// forge script script/DeployGovernedRegistries.s.sol --rpc-url $RPC --broadcast --account <keystore>
contract DeployGovernedRegistries is Script {
    function run() external returns (SeedList seedList, Feedback feedback) {
        address governance = vm.envAddress("GOVERNANCE_ACCOUNT");
        address escrow = vm.envAddress("ESCROW");
        vm.startBroadcast();
        seedList = new SeedList(governance);
        feedback = new Feedback(governance, escrow);
        vm.stopBroadcast();
        console.log("SeedList", address(seedList));
        console.log("Feedback", address(feedback));
    }
}
