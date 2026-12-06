// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Governed} from "../src/governance/Governed.sol";

contract GovernedHarness is Governed {
    uint256 public pokes;

    constructor(address g) Governed(g) {}

    function poke() external onlyGovernance {
        pokes++;
    }
}

contract GovernedTest is Test {
    event GovernanceChanged(address indexed previous, address indexed next);

    address gov = makeAddr("gov");
    address next = makeAddr("next");
    address alice = makeAddr("alice");
    GovernedHarness h;

    function setUp() public {
        h = new GovernedHarness(gov);
    }

    function test_constructorRejectsZero() public {
        vm.expectRevert(Governed.ZeroGovernance.selector);
        new GovernedHarness(address(0));
    }

    function test_nonGovernanceReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, alice));
        h.poke();
    }

    function test_governanceCanPoke() public {
        vm.prank(gov);
        h.poke();
        assertEq(h.pokes(), 1);
    }

    function test_setGovernanceRotatesAndEmits() public {
        vm.expectEmit(true, true, false, false);
        emit GovernanceChanged(gov, next);
        vm.prank(gov);
        h.setGovernance(next);
        assertEq(h.governance(), next);

        vm.prank(gov);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, gov));
        h.poke();
        vm.prank(next);
        h.poke();
    }

    function test_setGovernanceRejectsZero() public {
        vm.prank(gov);
        vm.expectRevert(Governed.ZeroGovernance.selector);
        h.setGovernance(address(0));
    }

    function test_setGovernanceNonGovernanceReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, alice));
        h.setGovernance(alice);
    }
}
