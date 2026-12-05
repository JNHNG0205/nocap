// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

contract MockUSDCTest is Test {
    MockUSDC usdc = new MockUSDC();

    function test_hasSixDecimalsLikeUSDC() public view {
        assertEq(usdc.decimals(), 6);
    }

    function test_anyoneCanMint() public {
        address alice = makeAddr("alice");
        vm.prank(alice);
        usdc.mint(alice, 5e6);
        assertEq(usdc.balanceOf(alice), 5e6);
    }
}
