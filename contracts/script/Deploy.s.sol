// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {EvaluatorRegistry} from "../src/EvaluatorRegistry.sol";
import {Escrow} from "../src/Escrow.sol";

/// Deploys MockUSDC, EvaluatorRegistry and Escrow, then writes deployments/<chainId>.json.
///
/// Env:
///   GOVERNANCE       Bloxchain account on Sepolia; any fixed address on Tachi (list is then frozen, TRD 2.1)
///   EVALUATORS       comma-separated initial evaluator addresses
///   CONFIRM_WINDOW   seconds, default 600   (escrow windows are immutable: redeploy to change)
///   EVAL_WINDOW      seconds, default 600
///   TAKEOVER_WINDOW  seconds, default 600
contract Deploy is Script {
    function run() external returns (MockUSDC usdc, EvaluatorRegistry registry, Escrow escrow) {
        address governance = vm.envAddress("GOVERNANCE");
        address[] memory evaluators = vm.envAddress("EVALUATORS", ",");
        uint64 confirmWindow = uint64(vm.envOr("CONFIRM_WINDOW", uint256(600)));
        uint64 evalWindow = uint64(vm.envOr("EVAL_WINDOW", uint256(600)));
        uint64 takeoverWindow = uint64(vm.envOr("TAKEOVER_WINDOW", uint256(600)));

        vm.startBroadcast();
        usdc = new MockUSDC();
        registry = new EvaluatorRegistry(governance, evaluators);
        escrow = new Escrow(usdc, registry, confirmWindow, evalWindow, takeoverWindow);
        vm.stopBroadcast();

        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeUint(key, "startBlock", block.number);
        vm.serializeAddress(key, "governance", governance);
        vm.serializeAddress(key, "evaluators", evaluators);
        vm.serializeAddress(key, "MockUSDC", address(usdc));
        vm.serializeAddress(key, "EvaluatorRegistry", address(registry));
        string memory json = vm.serializeAddress(key, "Escrow", address(escrow));
        vm.writeJson(json, string.concat("deployments/", vm.toString(block.chainid), ".json"));
    }
}
