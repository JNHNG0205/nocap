// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {SellerStake} from "../src/SellerStake.sol";
import {IBurnableERC20} from "../src/interfaces/IBurnableERC20.sol";

/// @notice Deploys SellerStake with the §6.2 demo values. Env: TOKEN, GOVERNANCE_ACCOUNT (the Bloxchain account).
/// Signer comes from the CLI (--account / --private-key flag), never from a file.
/// forge script script/DeploySellerStake.s.sol --rpc-url $RPC --broadcast --account <keystore>
contract DeploySellerStake is Script {
    function run() external returns (SellerStake ss) {
        IBurnableERC20 token = IBurnableERC20(vm.envAddress("TOKEN"));
        address governance = vm.envAddress("GOVERNANCE_ACCOUNT");
        uint256 bond = 10 ** uint256(token.decimals());
        vm.startBroadcast();
        ss = new SellerStake(token, governance, bond, 3 days, 1 days, 5, 2000);
        vm.stopBroadcast();
        console.log("SellerStake", address(ss));
    }
}
